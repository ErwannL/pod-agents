// Montage de la passerelle pour les tests : faux Orqea, modèle scripté, état et stockage en mémoire.

import request from "supertest";
import {
  EnvAiSourceProvider,
  ModelResolver,
  OrqeaClient,
  createLinkPolicy,
  createMemoryLogger,
  createScriptedProvider,
  defineAgent,
  loadAgent,
  type AgentConfig,
  type ScriptStep,
  type ScriptedRequest,
  type ScriptedTurn,
} from "@pod/core";
import { createDefaultRegistry } from "@pod/tools";
import { startFakeOrqea, type FakeOrqea } from "../../evals/support/fakeOrqea.ts";
import { TOKENS, isolationWorld } from "../../evals/isolation/world.ts";
import { createApp, type GatewayDeps } from "../src/app.ts";
import { PodAuthenticator } from "../src/auth.ts";
import { MemoryConversationStore } from "../src/conversations/store.ts";
import { AgentDailyCap, OrqeaPlanQuota } from "../src/quota.ts";
import { RunRegistry } from "../src/runs.ts";
import { MemorySharedState } from "../src/state/sharedState.ts";
import { AgentSwitchboard } from "../src/switches.ts";

export const CAROL_TOKEN = "tok_carol_quota_0123456789";
export const SECRETS = {
  runs: "runs-secret-0123456789-0123456789-abcdef",
  erasure: "erasure-secret-0123456789-0123456789-abc",
  admin: "admin-secret-0123456789-0123456789-abcdef",
};
export { TOKENS };

export interface Harness {
  app: ReturnType<typeof createApp>;
  fake: FakeOrqea;
  deps: GatewayDeps;
  provider: ReturnType<typeof createScriptedProvider>;
  logger: ReturnType<typeof createMemoryLogger>;
  clock: { now: number };
  close(): Promise<void>;
}

export async function harness(
  options: {
    script?: ScriptStep[] | ((req: ScriptedRequest) => ScriptedTurn);
    agent?: Partial<AgentConfig>;
    deps?: Partial<GatewayDeps>;
  } = {},
): Promise<Harness> {
  const world = isolationWorld();
  world.users.push({ id: 303, username: "carol", plan: "free", quotaExhausted: true });
  world.tokens[CAROL_TOKEN] = { userId: 303, status: "ok" };
  const fake = await startFakeOrqea(world);
  const logger = createMemoryLogger("debug");
  const clock = { now: Date.parse("2026-12-10T10:00:00Z") };
  const orqea = new OrqeaClient({ baseUrl: fake.url, logger });
  const state = new MemorySharedState(() => clock.now);
  const provider = createScriptedProvider(options.script ?? (() => ({ text: "Bonjour." })));
  const agent = await loadAgent(
    defineAgent({
      id: "test",
      name: "Test",
      model: "auto",
      recommendedModel: "claude-sonnet-5-5",
      systemPrompt: "Tu es un agent de test.",
      tools: ["list_my_tasks", "get_task"],
      triggers: ["chat", "schedule"],
      dailyLimit: 5,
      ...options.agent,
    }),
    "/nonexistent",
  );
  const runs = new RunRegistry(state);
  await runs.start();
  const deps: GatewayDeps = {
    agents: [agent],
    registry: createDefaultRegistry(),
    orqea,
    auth: new PodAuthenticator(orqea, { now: () => clock.now }),
    links: createLinkPolicy({ publicOrigin: "https://orqea.test" }),
    models: new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: true, hasOrqeaAuto: false }), anthropic: provider }),
    conversations: new MemoryConversationStore(() => new Date(clock.now)),
    state,
    runs,
    switches: new AgentSwitchboard(state, [], () => clock.now),
    dailyCap: new AgentDailyCap(state, () => new Date(clock.now)),
    planQuota: new OrqeaPlanQuota(orqea, null),
    logger,
    secrets: SECRETS,
    pingIntervalMs: 60_000,
    ...options.deps,
  };
  const app = createApp(deps);
  return {
    app,
    fake,
    deps,
    provider,
    logger,
    clock,
    close: async () => {
      await runs.stop();
      await fake.close();
    },
  };
}

export interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

export function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block.startsWith("event:"))
    .map((block) => {
      const lines = block.split("\n");
      return {
        event: lines[0]!.slice(6).trim(),
        data: JSON.parse(lines.find((l) => l.startsWith("data:"))!.slice(5)) as Record<string, unknown>,
      };
    });
}

/** POST /agents/:id/chat ; renvoie le statut, le corps JSON ou les événements SSE. */
export async function chat(h: Harness, token: string, body: Record<string, unknown>, agentId = "test") {
  const res = await request(h.app)
    .post(`/agents/${agentId}/chat`)
    .set("authorization", `Bearer ${token}`)
    .send(body)
    .buffer(true)
    .parse((r, cb) => {
      let data = "";
      r.setEncoding("utf8");
      r.on("data", (c: string) => (data += c));
      r.on("end", () => cb(null, data));
    });
  const text = res.body as string;
  const isSse = String(res.headers["content-type"] ?? "").startsWith("text/event-stream");
  return {
    status: res.status,
    headers: res.headers,
    events: isSse ? parseSse(text) : [],
    json: !isSse && text ? (JSON.parse(text) as Record<string, unknown>) : null,
  };
}
