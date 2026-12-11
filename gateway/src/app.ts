// Passerelle HTTP du Pod (Express).
//
// Routes du front (jeton `pod` en `Authorization: Bearer`, validé par Orqea `GET /api/user/me`) :
//   GET    /agents                                   agents disponibles pour l'utilisateur
//   POST   /agents/:agentId/chat                     message, réponse en SSE
//   GET    /agents/:agentId/conversations            conversations de l'utilisateur
//   GET    /agents/:agentId/conversations/:id        messages d'une conversation (ajout)
//   DELETE /agents/:agentId/conversations/:id        suppression à la demande
// Routes de service (secret dédié à chaque route, jamais le jeton admin d'Orqea) :
//   POST   /agents/:agentId/runs                     déclenchement différé (POD_RUNS_SECRET), exécuteur `deferred.ts`
//   DELETE /users/:id/data                           effacement du compte (POD_ERASURE_SECRET)
//   GET    /users/:id/data                           export RGPD (POD_ERASURE_SECRET) (ajout)
//   GET    /admin/agents, PUT /admin/agents/:agentId/switch   interrupteur (POD_ADMIN_SECRET) (ajout)
//   GET    /healthz
//
// L'identité vient UNIQUEMENT du jeton (SEC-01) : aucun identifiant d'utilisateur n'est lu dans
// le corps ou les paramètres des routes du front.

import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import {
  ConfigError,
  ModelError,
  OrqeaError,
  runAgent,
  systemMessage,
  type AgentEvent,
  type LinkPolicy,
  type LoadedAgent,
  type Logger,
  type ModelResolver,
  type OrqeaClient,
  type RunResult,
  type Trigger,
} from "@pod/core";
import { createUserContext, type UserContext } from "@pod/core/gateway";
import type { ToolRegistry } from "@pod/tools";
import { bearerToken, secretMatches, type Identity, type PodAuthenticator } from "./auth.ts";
import { CONVERSATION_ID, conversationTitle, type ConversationStore } from "./conversations/store.ts";
import { agentKeysPrefix, DeferredBusyError, deferredRunKey } from "./deferred.ts";
import type { AgentDailyCap, PlanQuota } from "./quota.ts";
import type { RunRegistry } from "./runs.ts";
import { SseStream } from "./sse.ts";
import type { SharedState } from "./state/sharedState.ts";
import type { AgentSwitchboard } from "./switches.ts";

export const MAX_MESSAGE_LENGTH = 4_000;
export const DEFAULT_MAX_STREAMS_PER_USER = 2;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const IDEMPOTENCY_TTL_S = 7 * 86_400;

/** Exécution différée (jalon 5) : le Pod obtient d'Orqea la délégation et le jeton associé, puis lance l'agent. */
export interface DeferredRunRequest {
  agentId: string;
  trigger: Exclude<Trigger, "chat">;
  delegationId: string;
  idempotencyKey: string;
  event: RunEvent | null;
  correlationId: string;
}

export interface DeferredRunner {
  /**
   * Lance l'exécution (en arrière-plan) et rend son identifiant ; `duplicate` si l'exécuteur a déjà
   * accepté cette clé (aucune exécution). Lève `DeferredBusyError` s'il ne peut rien accepter (503).
   */
  enqueue(request: DeferredRunRequest): Promise<{ runId: string; duplicate?: boolean }>;
}

export interface GatewayDeps {
  agents: readonly LoadedAgent[];
  registry: ToolRegistry;
  orqea: OrqeaClient;
  auth: PodAuthenticator;
  links: LinkPolicy;
  models: ModelResolver;
  conversations: ConversationStore;
  state: SharedState;
  runs: RunRegistry;
  switches: AgentSwitchboard;
  dailyCap: AgentDailyCap;
  planQuota: PlanQuota;
  logger: Logger;
  secrets: { runs?: string; erasure?: string; admin?: string };
  /** Plafonds journaliers imposés par l'exploitation (`POD_DAILY_LIMIT_<AGENT>`), prioritaires sur l'agent. */
  dailyLimits?: Readonly<Record<string, number>>;
  maxStreamsPerUser?: number;
  deferredRunner?: DeferredRunner;
  pingIntervalMs?: number;
  /** URL des offres, renvoyée avec un refus de quota quand Orqea n'en donne pas. */
  upgradeUrl?: string | null;
  now?: () => Date;
}

interface Caller {
  token: string;
  identity: Identity;
  correlationId: string;
}

const chatBody = z.strictObject({
  message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  conversationId: z.string().regex(CONVERSATION_ID).optional(),
});

const ORQEA_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Événement Orqea qui déclenche une exécution différée (`trigger: "event"`), envoyé par Orqea seul.
 * Faits typés seulement : jamais le contenu d'une carte (l'agent le relit avec ses outils, sous délégation).
 */
export const runEventSchema = z.strictObject({
  /** Type d'événement Orqea, ex. `card.created`, `form.submitted`, `poche.captured`. */
  type: z.string().regex(/^[a-z]+(?:[._][a-z]+)+$/).max(64),
  boardId: z.string().regex(ORQEA_ID),
  listId: z.string().regex(ORQEA_ID).optional(),
  cardId: z.string().regex(ORQEA_ID).optional(),
  /** Exécution de CI concernée (ex. `ci_run.failed` pour Castor) : identifiant opaque, jamais un journal. */
  ciRunId: z.string().regex(ORQEA_ID).optional(),
  /** Révision de la ressource au moment de l'événement (idempotence, rejeu). */
  revision: z.number().int().nonnegative().optional(),
  /** Auteur de l'action à l'origine de l'événement (id Orqea ; jamais un nom ni une adresse). */
  actor: z.string().regex(ORQEA_ID).optional(),
  /** Origine : `web`, `form`, `poche`, `api`, `agent`… */
  source: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/).optional(),
});

export type RunEvent = z.infer<typeof runEventSchema>;

const runBody = z
  .strictObject({
    trigger: z.enum(["schedule", "event"]),
    delegationId: z.string().regex(USER_ID),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/),
    event: runEventSchema.optional(),
  })
  .refine((b) => (b.trigger === "event") === (b.event !== undefined), { message: "event requis pour trigger=event, et seulement là" });

const switchBody = z.strictObject({ enabled: z.boolean() });

export function createApp(deps: GatewayDeps): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback, uniquelocal");

  const agents = new Map(deps.agents.map((a) => [a.id, a]));
  const log = deps.logger;
  const maxStreams = deps.maxStreamsPerUser ?? DEFAULT_MAX_STREAMS_PER_USER;

  // Identifiant de corrélation : repris de l'en-tête s'il est sain, sinon créé ; renvoyé au client.
  app.use((req, res, next) => {
    const presented = req.get("x-request-id");
    const correlationId = presented && /^[A-Za-z0-9-]{8,64}$/.test(presented) ? presented : randomUUID();
    res.locals.correlationId = correlationId;
    res.setHeader("X-Request-Id", correlationId);
    const started = Date.now();
    res.on("finish", () => {
      log.info("http.request", {
        correlationId,
        method: req.method,
        route: routeOf(req),
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    next();
  });
  app.use(express.json({ limit: "16kb" }));

  const fail = (res: Response, status: number, code: string, extra: Record<string, unknown> = {}) => {
    res.status(status).json({ code, ...extra });
  };

  /** Valide le jeton `pod` auprès d'Orqea ; répond lui-même en cas d'échec. */
  const authenticate = async (req: Request, res: Response): Promise<Caller | null> => {
    const correlationId = res.locals.correlationId as string;
    const token = bearerToken(req.get("authorization"));
    if (!token) {
      fail(res, 401, "UNAUTHORIZED");
      return null;
    }
    try {
      const identity = await deps.auth.identify(token, correlationId);
      return { token, identity, correlationId };
    } catch (err) {
      if (err instanceof OrqeaError) {
        if (err.code === "token_revoked") fail(res, 401, "TOKEN_REVOKED");
        else if (err.code === "unauthorized") fail(res, 401, "UNAUTHORIZED");
        else if (err.code === "token_scope") fail(res, 403, "TOKEN_SCOPE");
        else fail(res, 503, "ORQEA_UNAVAILABLE", { message: systemMessage("orqea_unavailable", "fr"), retryable: true });
        return null;
      }
      throw err;
    }
  };

  const findAgent = (req: Request, res: Response): LoadedAgent | null => {
    const agent = agents.get(String(req.params.agentId));
    if (!agent) fail(res, 404, "AGENT_NOT_FOUND");
    return agent ?? null;
  };

  const planAllows = (agent: LoadedAgent, plan: string | null) => !agent.plans || (plan !== null && agent.plans.includes(plan));
  const dailyLimitOf = (agent: LoadedAgent) => deps.dailyLimits?.[agent.id] ?? agent.dailyLimit;

  const serviceAuth = (req: Request, res: Response, secret: string | undefined): boolean => {
    if (secretMatches(bearerToken(req.get("authorization")), secret)) return true;
    fail(res, 401, "UNAUTHORIZED");
    return false;
  };

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  // --- Front -------------------------------------------------------------------------------

  app.get("/agents", async (req, res) => {
    const caller = await authenticate(req, res);
    if (!caller) return;
    const list = [];
    for (const agent of deps.agents) {
      if (!agent.triggers.includes("chat") || !planAllows(agent, caller.identity.plan)) continue;
      list.push({
        id: agent.id,
        name: agent.name,
        description: agent.description ?? null,
        version: agent.version ?? null,
        enabled: await deps.switches.isEnabled(agent.id),
        dailyLimit: dailyLimitOf(agent),
      });
    }
    res.json({ agents: list });
  });

  app.post("/agents/:agentId/chat", async (req, res) => {
    const caller = await authenticate(req, res);
    if (!caller) return;
    const agent = findAgent(req, res);
    if (!agent) return;
    const userId = caller.identity.id;
    const locale = (caller.identity.locale ?? "fr").slice(0, 2).toLowerCase();
    if (!agent.triggers.includes("chat")) return fail(res, 404, "AGENT_NOT_FOUND");
    if (!planAllows(agent, caller.identity.plan)) return fail(res, 403, "AGENT_NOT_IN_PLAN", { upgradeUrl: deps.upgradeUrl ?? null });
    if (!(await deps.switches.isEnabled(agent.id))) {
      return fail(res, 503, "AGENT_DISABLED", { message: systemMessage("agent_disabled", locale), retryable: false });
    }
    const parsed = chatBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, "INVALID_REQUEST");
    const { message } = parsed.data;

    const ctx = createUserContext({
      token: caller.token,
      user: caller.identity,
      agentId: agent.id,
      trigger: "chat",
      correlationId: caller.correlationId,
    });

    let conversation = parsed.data.conversationId
      ? await deps.conversations.get(userId, agent.id, parsed.data.conversationId)
      : null;
    if (parsed.data.conversationId && !conversation) return fail(res, 404, "CONVERSATION_NOT_FOUND");

    if (!(await deps.runs.acquireSlot(userId, maxStreams))) return fail(res, 429, "TOO_MANY_STREAMS");
    const runId = randomUUID();
    const controller = new AbortController();
    let registeredFor: string | null = null;
    let sse: SseStream | null = null;
    try {
      // 1. Modèle (avant tout décompte : une indisponibilité ne coûte rien à l'utilisateur).
      let resolved;
      try {
        resolved = await deps.models.resolve(ctx, { model: agent.model, recommendedModel: agent.recommendedModel, effort: agent.effort });
      } catch (err) {
        if (err instanceof ConfigError || err instanceof ModelError || err instanceof OrqeaError) {
          log.warn("chat.model_unresolved", { correlationId: ctx.correlationId, agent: agent.id, errorName: err.name });
          return fail(res, 503, "MODEL_UNAVAILABLE", { message: systemMessage("model_unavailable", locale), retryable: true });
        }
        throw err;
      }

      // 2. Plafond du Pod par agent et par jour, puis 3. quota IA du plan (décompté par Orqea).
      if (!(await deps.dailyCap.take(agent.id, userId, dailyLimitOf(agent)))) {
        return fail(res, 429, "AGENT_DAILY_LIMIT", { message: systemMessage("agent_daily_limit", locale), retryable: false });
      }
      let quota;
      try {
        quota = await deps.planQuota.consume(ctx, agent.id);
      } catch (err) {
        await deps.dailyCap.giveBack(agent.id, userId);
        if (err instanceof OrqeaError && err.isAuthFailure) {
          deps.auth.forget(caller.token);
          return fail(res, err.code === "token_scope" ? 403 : 401, err.code === "token_revoked" ? "TOKEN_REVOKED" : err.code === "token_scope" ? "TOKEN_SCOPE" : "UNAUTHORIZED");
        }
        if (err instanceof OrqeaError) {
          return fail(res, 503, "ORQEA_UNAVAILABLE", { message: systemMessage("orqea_unavailable", locale), retryable: true });
        }
        throw err;
      }
      if (!quota.ok) {
        await deps.dailyCap.giveBack(agent.id, userId);
        return fail(res, 402, quota.code, { message: quota.message, upgradeUrl: quota.upgradeUrl, retryable: false });
      }

      // 4. Conversation et historique (filtrés par l'utilisateur).
      conversation ??= await deps.conversations.create(userId, agent.id, conversationTitle(message));
      const history = parsed.data.conversationId
        ? (await deps.conversations.messages(userId, agent.id, conversation.id, agent.limits.maxHistoryMessages)).map((m) => ({
            role: m.role,
            text: m.text,
          }))
        : [];

      // 5. Flux SSE. Un nouveau message dans la conversation annule l'exécution précédente.
      sse = new SseStream(res, deps.pingIntervalMs);
      res.on("close", () => controller.abort());
      sse.send("start", { conversationId: conversation.id, runId, agent: agent.id });
      await deps.runs.register(conversation.id, runId, controller);
      registeredFor = conversation.id;

      const result = await streamRun(sse, {
        agent,
        ctx,
        input: message,
        history,
        toolset: deps.registry.toolsetFor(agent, { orqea: deps.orqea, links: deps.links, ...(deps.now ? { now: deps.now } : {}) }),
        model: { provider: resolved.provider, model: resolved.model, ...(resolved.effort ? { effort: resolved.effort } : {}) },
        linkPolicy: deps.links,
        signal: controller.signal,
        logger: log,
        ...(deps.now ? { now: deps.now } : {}),
      });

      if (result.outcome === "unauthorized") deps.auth.forget(caller.token);
      await deps.conversations.append(userId, agent.id, conversation.id, [
        { role: "user", text: message },
        ...(result.text ? [{ role: "assistant" as const, text: result.text }] : []),
      ]);
      log.info("chat.usage", {
        correlationId: ctx.correlationId,
        agent: agent.id,
        userId,
        source: resolved.source,
        model: result.model,
        tokensIn: result.usage.inputTokens,
        tokensOut: result.usage.outputTokens,
        cacheReadTokens: result.usage.cacheReadTokens,
        outcome: result.outcome,
      });
      sse.send("done", {
        conversationId: conversation.id,
        runId,
        outcome: result.outcome,
        usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
      });
    } catch (err) {
      log.error("chat.failed", { correlationId: ctx.correlationId, agent: agent.id, errorName: err instanceof Error ? err.name : "unknown" });
      if (sse) {
        sse.send("error", { code: "internal", message: systemMessage("internal", locale), retryable: true });
      } else if (!res.headersSent) {
        fail(res, 500, "INTERNAL", { message: systemMessage("internal", locale), retryable: true });
      }
    } finally {
      sse?.end();
      await deps.runs.releaseSlot(userId).catch(() => undefined);
      if (registeredFor) await deps.runs.unregister(registeredFor, runId).catch(() => undefined);
    }
  });

  app.get("/agents/:agentId/conversations", async (req, res) => {
    const caller = await authenticate(req, res);
    if (!caller) return;
    const agent = findAgent(req, res);
    if (!agent) return;
    const list = await deps.conversations.list(caller.identity.id, agent.id);
    res.json({ conversations: list.map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt })) });
  });

  app.get("/agents/:agentId/conversations/:id", async (req, res) => {
    const caller = await authenticate(req, res);
    if (!caller) return;
    const agent = findAgent(req, res);
    if (!agent) return;
    const id = String(req.params.id);
    const conversation = CONVERSATION_ID.test(id) ? await deps.conversations.get(caller.identity.id, agent.id, id) : null;
    if (!conversation) return fail(res, 404, "CONVERSATION_NOT_FOUND");
    const messages = await deps.conversations.messages(caller.identity.id, agent.id, id, 200);
    res.json({
      conversation: { id: conversation.id, title: conversation.title, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt },
      messages,
    });
  });

  app.delete("/agents/:agentId/conversations/:id", async (req, res) => {
    const caller = await authenticate(req, res);
    if (!caller) return;
    const agent = findAgent(req, res);
    if (!agent) return;
    const id = String(req.params.id);
    const deleted = CONVERSATION_ID.test(id) ? await deps.conversations.delete(caller.identity.id, agent.id, id) : false;
    if (!deleted) return fail(res, 404, "CONVERSATION_NOT_FOUND");
    res.status(204).end();
  });

  // --- Service -----------------------------------------------------------------------------

  app.post("/agents/:agentId/runs", async (req, res) => {
    if (!serviceAuth(req, res, deps.secrets.runs)) return;
    const agent = findAgent(req, res);
    if (!agent) return;
    const parsed = runBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, "INVALID_REQUEST");
    const { trigger, delegationId, idempotencyKey, event } = parsed.data;
    if (!agent.triggers.includes(trigger)) return fail(res, 422, "TRIGGER_NOT_ALLOWED");
    if (!(await deps.switches.isEnabled(agent.id))) return fail(res, 503, "AGENT_DISABLED");
    // Idempotence (toutes instances) : une clé acceptée ne l'est plus pendant 7 jours, sauf si l'exécuteur
    // la rend (exécution rejouable : rien écrit, rien demandé au modèle).
    const key = deferredRunKey(agent.id, idempotencyKey);
    if (!(await deps.state.setIfAbsent(key, "1", IDEMPOTENCY_TTL_S))) return fail(res, 409, "DUPLICATE_RUN");
    if (!deps.deferredRunner) {
      await deps.state.del(key);
      return fail(res, 501, "DEFERRED_RUNS_NOT_IMPLEMENTED");
    }
    try {
      const { runId, duplicate } = await deps.deferredRunner.enqueue({
        agentId: agent.id,
        trigger,
        delegationId,
        idempotencyKey,
        event: event ?? null,
        correlationId: res.locals.correlationId as string,
      });
      if (duplicate) return fail(res, 409, "DUPLICATE_RUN");
      res.status(202).json({ runId });
    } catch (err) {
      await deps.state.del(key);
      if (err instanceof DeferredBusyError) return fail(res, 503, "DEFERRED_BUSY", { retryable: true });
      throw err;
    }
  });

  app.delete("/users/:id/data", async (req, res) => {
    if (!serviceAuth(req, res, deps.secrets.erasure)) return;
    const id = String(req.params.id);
    if (!USER_ID.test(id)) return fail(res, 400, "INVALID_REQUEST");
    const deleted = await deps.conversations.deleteUser(id);
    // Clés des exécutions différées rangées sous cet utilisateur (périodes faites, révisions traitées).
    const deferredKeys = await deps.state.delByPrefix(agentKeysPrefix(id));
    log.info("erasure.done", { correlationId: res.locals.correlationId as string, deleted, count: deferredKeys });
    res.json({ deleted, deferredKeys });
  });

  app.get("/users/:id/data", async (req, res) => {
    if (!serviceAuth(req, res, deps.secrets.erasure)) return;
    const id = String(req.params.id);
    if (!USER_ID.test(id)) return fail(res, 400, "INVALID_REQUEST");
    res.json({ conversations: await deps.conversations.exportUser(id) });
  });

  app.get("/admin/agents", async (req, res) => {
    if (!serviceAuth(req, res, deps.secrets.admin)) return;
    const list = [];
    for (const agent of deps.agents) {
      list.push({ id: agent.id, name: agent.name, version: agent.version ?? null, enabled: await deps.switches.isEnabled(agent.id), dailyLimit: dailyLimitOf(agent) });
    }
    res.json({ agents: list });
  });

  app.put("/admin/agents/:agentId/switch", async (req, res) => {
    if (!serviceAuth(req, res, deps.secrets.admin)) return;
    const agent = findAgent(req, res);
    if (!agent) return;
    const parsed = switchBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, "INVALID_REQUEST");
    await deps.switches.set(agent.id, parsed.data.enabled);
    log.info("agent.switch", { correlationId: res.locals.correlationId as string, agent: agent.id, enabled: parsed.data.enabled });
    res.json({ id: agent.id, enabled: parsed.data.enabled });
  });

  app.use((_req, res) => fail(res, 404, "NOT_FOUND"));

  // Erreurs : JSON invalide, corps trop gros, ou imprévu (jamais de pile ni de détail renvoyé).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string } | null)?.type;
    if (type === "entity.parse.failed") return fail(res, 400, "INVALID_JSON");
    if (type === "entity.too.large") return fail(res, 413, "PAYLOAD_TOO_LARGE");
    log.error("http.unhandled", { correlationId: res.locals.correlationId as string, errorName: err instanceof Error ? err.name : "unknown" });
    if (!res.headersSent) fail(res, 500, "INTERNAL");
    else res.end();
  });

  return app;
}

/** Relaie les événements de la boucle sur le flux SSE et renvoie le résultat de l'exécution. */
async function streamRun(sse: SseStream, options: Parameters<typeof runAgent>[0] & { ctx: UserContext }): Promise<RunResult> {
  const run = runAgent(options);
  for (;;) {
    const step = await run.next();
    if (step.done) return step.value;
    sendEvent(sse, step.value);
  }
}

function sendEvent(sse: SseStream, event: AgentEvent): void {
  switch (event.type) {
    case "text":
      sse.send("text", { text: event.text });
      break;
    case "tool":
      sse.send(
        "tool",
        event.phase === "start"
          ? { phase: "start", callId: event.callId, name: event.name, label: event.label }
          : { phase: "end", callId: event.callId, name: event.name, ok: event.ok },
      );
      break;
    case "proposal":
      sse.send("proposal", { callId: event.callId, proposal: event.proposal });
      break;
    case "stopped":
      sse.send("stopped", { reason: event.reason, message: event.message });
      break;
    case "review":
      // Codes de relecture internes : journalisés par la boucle, jamais montrés au front.
      break;
    case "error":
      sse.send("error", { code: event.code, message: event.message, retryable: event.retryable });
      break;
  }
}

/** Gabarit de route (jamais l'URL réelle, qui porte des identifiants). */
function routeOf(req: Request): string {
  const route = (req as Request & { route?: { path?: unknown } }).route;
  return typeof route?.path === "string" ? route.path : "unmatched";
}
