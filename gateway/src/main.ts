// Démarrage de la passerelle : configuration, agents, outils, état partagé, stockage, HTTP.
// Lancement : `npm start` (Node 22, TypeScript exécuté directement, sans étape de build).

import { createPool } from "mysql2/promise";
import {
  ConfigError,
  EnvAiSourceProvider,
  ModelResolver,
  OrqeaAiSourceProvider,
  OrqeaClient,
  allToolsOf,
  createAnthropicProvider,
  createLinkPolicy,
  createLogger,
  createOrqeaAutoProvider,
  type ModelProvider,
} from "@pod/core";
import { loadAllAgents } from "@pod/agents";
import { createDefaultRegistry } from "@pod/tools";
import { LogAlertSink } from "./alerts.ts";
import { createApp } from "./app.ts";
import { PodAuthenticator } from "./auth.ts";
import { describeConfig, loadConfig } from "./config.ts";
import { MysqlConversationStore, type SqlExecutor } from "./conversations/mysqlStore.ts";
import { MemoryConversationStore, type ConversationStore } from "./conversations/store.ts";
import { GatewayDeferredRunner } from "./deferred.ts";
import { OrqeaDelegationSource } from "./delegations.ts";
import { AgentDailyCap, OrqeaPlanQuota, UnlimitedPlanQuota } from "./quota.ts";
import { startRetentionPurge } from "./retention.ts";
import { RunRegistry } from "./runs.ts";
import { MemorySharedState, type SharedState } from "./state/sharedState.ts";
import { RedisSharedState } from "./state/redisState.ts";
import { AgentSwitchboard } from "./switches.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const secretValues = [
    config.anthropicApiKey,
    config.orqeaAutoApiKey,
    config.secrets.runs,
    config.secrets.erasure,
    config.secrets.admin,
    config.orqeaServiceSecret,
  ].filter(
    (v): v is string => typeof v === "string",
  );
  const logger = createLogger({ level: config.logLevel, secrets: secretValues });
  const production = process.env.NODE_ENV === "production";

  if (production && config.planQuota === "off") throw new ConfigError("POD_PLAN_QUOTA=off est interdit en production.");
  if (production && (!config.redisUrl || !config.databaseUrl)) {
    throw new ConfigError("En production, REDIS_URL et DATABASE_URL sont obligatoires (plusieurs instances, conversations durables).");
  }

  const orqea = new OrqeaClient({ baseUrl: config.orqeaApiUrl, timeoutMs: config.orqeaTimeoutMs, logger });
  const links = createLinkPolicy({
    publicOrigin: config.orqeaPublicUrl,
    ...(config.cardUrlTemplate ? { cardUrlTemplate: config.cardUrlTemplate } : {}),
    ...(config.boardUrlTemplate ? { boardUrlTemplate: config.boardUrlTemplate } : {}),
    extraAllowedHosts: config.extraLinkHosts,
  });

  const registry = createDefaultRegistry();
  const agents = await loadAllAgents();
  for (const agent of agents) registry.assertKnown(agent.id, allToolsOf(agent));

  const anthropic: ModelProvider | undefined = config.anthropicApiKey
    ? createAnthropicProvider({
        apiKey: config.anthropicApiKey,
        ...(config.anthropicBaseUrl ? { baseURL: config.anthropicBaseUrl } : {}),
        serverFallback: config.anthropicServerFallback,
      })
    : undefined;
  const orqeaAuto = config.orqeaAutoUrl
    ? {
        provider: createOrqeaAutoProvider({
          baseUrl: config.orqeaAutoUrl,
          ...(config.orqeaAutoApiKey ? { apiKey: config.orqeaAutoApiKey } : {}),
        }),
        model: config.orqeaAutoModel,
      }
    : undefined;
  const models = new ModelResolver({
    sources:
      config.aiSource === "orqea"
        ? new OrqeaAiSourceProvider(orqea)
        : new EnvAiSourceProvider({ hasAnthropicKey: Boolean(anthropic), hasOrqeaAuto: Boolean(orqeaAuto) }),
    ...(anthropic ? { anthropic } : {}),
    anthropicForKey: (apiKey) => createAnthropicProvider({ apiKey, serverFallback: config.anthropicServerFallback }),
    ...(orqeaAuto ? { orqeaAuto } : {}),
    defaultAnthropicModel: config.defaultModel,
  });

  const state: SharedState = config.redisUrl ? new RedisSharedState(config.redisUrl) : new MemorySharedState();
  let conversations: ConversationStore;
  let pool: ReturnType<typeof createPool> | null = null;
  if (config.databaseUrl) {
    pool = createPool({ uri: config.databaseUrl, connectionLimit: 10, timezone: "Z", dateStrings: false });
    const store = new MysqlConversationStore(pool as unknown as SqlExecutor);
    if (config.migrateDatabase) await store.migrate();
    conversations = store;
  } else {
    logger.warn("gateway.memory_store", { reason: "DATABASE_URL absent : conversations en mémoire (développement)" });
    conversations = new MemoryConversationStore();
  }

  const runs = new RunRegistry(state);
  await runs.start();
  const stopPurge = startRetentionPurge({ store: conversations, state, logger, days: config.retentionDays });

  const auth = new PodAuthenticator(orqea, { ttlMs: config.identityCacheMs });
  const switches = new AgentSwitchboard(state, config.disabledAgents);
  const planQuota = config.planQuota === "off" ? new UnlimitedPlanQuota() : new OrqeaPlanQuota(orqea, config.upgradeUrl);
  // Exécuteur différé (jalon 5) : seulement si Orqea peut appeler le Pod ET le Pod appeler Orqea.
  const deferredRunner =
    config.secrets.runs && config.orqeaServiceSecret
      ? new GatewayDeferredRunner({
          agents,
          registry,
          orqea,
          auth,
          delegations: new OrqeaDelegationSource(orqea, config.orqeaServiceSecret),
          links,
          models,
          state,
          switches,
          planQuota,
          alerts: new LogAlertSink(logger),
          logger,
          concurrency: config.deferredConcurrency,
        })
      : undefined;

  const app = createApp({
    agents,
    registry,
    orqea,
    auth,
    links,
    models,
    conversations,
    state,
    runs,
    switches,
    dailyCap: new AgentDailyCap(state),
    planQuota,
    logger,
    secrets: config.secrets,
    dailyLimits: config.dailyLimits,
    maxStreamsPerUser: config.maxStreamsPerUser,
    upgradeUrl: config.upgradeUrl,
    ...(deferredRunner ? { deferredRunner } : {}),
  });

  const server = app.listen(config.port, () => {
    logger.info("gateway.start", { port: config.port, count: agents.length, reason: describeConfig(config) });
  });
  // Flux SSE longs : pas de délai de requête côté Node (nginx borne la lecture).
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info("gateway.stop", { reason: signal });
    stopPurge();
    server.close();
    await deferredRunner?.close().catch(() => undefined);
    await runs.stop().catch(() => undefined);
    await state.close().catch(() => undefined);
    await pool?.end().catch(() => undefined);
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  const name = err instanceof Error ? err.name : "unknown";
  const message = err instanceof ConfigError ? err.message : "échec du démarrage";
  process.stderr.write(`${JSON.stringify({ level: "error", event: "gateway.boot_failed", errorName: name, reason: message })}\n`);
  process.exit(1);
});
