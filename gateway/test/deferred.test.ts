// Exécuteur différé (jalon 5) : `POST /agents/:agentId/runs` de bout en bout, sans modèle (modèle
// scripté) et contre le faux Orqea partagé, qui sert aussi les routes de service des délégations.

import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  EnvAiSourceProvider,
  ModelResolver,
  OrqeaClient,
  createLinkPolicy,
  createMemoryLogger,
  createScriptedProvider,
  defineAgent,
  isDeferredAbort,
  loadAgent,
  runAgent,
  type AgentConfig,
  type DeferredHandler,
  type DeferredRunInput,
  type LoadedAgent,
  type ScriptStep,
  type ScriptedRequest,
  type ScriptedTurn,
} from "@pod/core";
import { READ_TOOLS, ToolRegistry, defineTool } from "@pod/tools";
import { FAKE_SERVICE_SECRET, startFakeOrqea, type FakeDelegation, type FakeOrqea, type FakeWorld } from "../../evals/support/fakeOrqea.ts";
import { ALICE, IDS, isolationWorld } from "../../evals/isolation/world.ts";
import type { PodAlert } from "../src/alerts.ts";
import { createApp } from "../src/app.ts";
import { PodAuthenticator } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { MemoryConversationStore } from "../src/conversations/store.ts";
import { AGENT_KEY_DONE_TTL_S, GatewayDeferredRunner, agentKeysPrefix, deferredRunKey, type DeferredRunReport } from "../src/deferred.ts";
import { OrqeaDelegationSource, parseDelegationGrant } from "../src/delegations.ts";
import { AgentDailyCap, OrqeaPlanQuota } from "../src/quota.ts";
import { RETENTION_DAYS } from "../src/retention.ts";
import { RunRegistry } from "../src/runs.ts";
import { MemorySharedState, type SharedState } from "../src/state/sharedState.ts";
import { AgentSwitchboard } from "../src/switches.ts";
import { SECRETS } from "./helpers.ts";

const DELEG_TOKEN = "tok_delegation_alice_0123456789";
const CAROL_TOKEN = "tok_delegation_carol_0123456789";
const CAROL = 303;

// Outil `delegated` de test : il compte ses exécutions (aucune route `delegatedWrite` n'existe dans le socle).
const touched: Array<{ boardId: number; writer: boolean }> = [];
const touchCard = defineTool({
  name: "touch_card",
  level: "delegated",
  description: "Outil de test : écriture déléguée simulée sur un board.",
  input: z.strictObject({ boardId: z.number().int().positive() }),
  async handler(input, tc) {
    touched.push({ boardId: input.boardId, writer: tc.writer !== undefined });
    return { touched: true };
  },
});

function testRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of READ_TOOLS) registry.register(tool);
  return registry.register(touchCard);
}

let handler: DeferredHandler = async () => ({ status: "completed" });

const RELAY: AgentConfig = {
  id: "relay",
  name: "Relais",
  model: "auto",
  recommendedModel: "claude-sonnet-5-5",
  systemPrompt: "Tu traites les déclenchements différés.",
  tools: ["get_task"],
  triggers: ["chat", "schedule", "event"],
  toolsByTrigger: { schedule: ["get_task", "list_lists", "touch_card"], event: ["get_task", "list_lists", "touch_card"] },
};

const CUSTOM: AgentConfig = {
  id: "custom",
  name: "Sur mesure",
  model: "auto",
  systemPrompt: "Agent à traitement différé propre.",
  tools: ["get_task"],
  triggers: ["schedule"],
  toolsByTrigger: { schedule: ["get_task", "list_lists", "touch_card"] },
  limits: { maxTotalTokens: 1_000 },
  runDeferred: (input) => handler(input),
};

function delegation(overrides: Partial<FakeDelegation> = {}): FakeDelegation {
  return {
    id: "dg-1",
    agentId: "relay",
    userId: ALICE,
    token: DELEG_TOKEN,
    boardIds: [IDS.boardAlice],
    tools: ["get_task", "list_lists", "touch_card"],
    writesWithoutConfirmation: ["touch_card"],
    status: "active",
    ...overrides,
  };
}

interface Instance {
  runner: GatewayDeferredRunner;
  app: ReturnType<typeof createApp>;
}

interface Setup {
  fake: FakeOrqea;
  world: FakeWorld;
  state: SharedState;
  provider: ReturnType<typeof createScriptedProvider>;
  logger: ReturnType<typeof createMemoryLogger>;
  switches: AgentSwitchboard;
  alerts: PodAlert[];
  reports: DeferredRunReport[];
  runner: GatewayDeferredRunner;
  app: ReturnType<typeof createApp>;
  instance(): Instance;
  post(agentId: string, body: Record<string, unknown>, app?: ReturnType<typeof createApp>): request.Test;
  requests(path: string | RegExp, method?: string): number;
  close(): Promise<void>;
}

let current: Setup | null = null;
afterEach(async () => {
  await current?.close();
  current = null;
  touched.length = 0;
  handler = async () => ({ status: "completed" });
});

async function setup(
  options: {
    script?: ScriptStep[] | ((req: ScriptedRequest) => ScriptedTurn);
    delegations?: FakeDelegation[];
    world?: (world: FakeWorld) => void;
    concurrency?: number;
    maxQueued?: number;
    graceMs?: number;
    agents?: AgentConfig[];
  } = {},
): Promise<Setup> {
  const world = isolationWorld();
  world.users.push({ id: CAROL, username: "carol", plan: "free", quotaExhausted: true });
  world.boards.push({ id: 41, title: "Board de Carol", members: [CAROL], lists: [{ id: 411, title: "À faire", position: 1 }], labels: [], priorities: [] });
  world.tokens[DELEG_TOKEN] = { userId: ALICE, status: "ok" };
  world.tokens[CAROL_TOKEN] = { userId: CAROL, status: "ok" };
  world.delegations = options.delegations ?? [delegation()];
  options.world?.(world);
  const fake = await startFakeOrqea(world);
  const logger = createMemoryLogger("debug");
  const orqea = new OrqeaClient({ baseUrl: fake.url, logger });
  const state = new MemorySharedState();
  const provider = createScriptedProvider(options.script ?? [{ text: "Fait." }]);
  const agents: LoadedAgent[] = [];
  for (const config of options.agents ?? [RELAY, CUSTOM]) agents.push(await loadAgent(defineAgent(config), "/nonexistent"));
  const registry = testRegistry();
  const links = createLinkPolicy({ publicOrigin: "https://orqea.test" });
  const models = new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: true, hasOrqeaAuto: false }), anthropic: provider });
  const switches = new AgentSwitchboard(state, [], () => 0);
  const planQuota = new OrqeaPlanQuota(orqea, null);
  const alerts: PodAlert[] = [];
  const reports: DeferredRunReport[] = [];
  const runners: GatewayDeferredRunner[] = [];

  const instance = (): Instance => {
    const auth = new PodAuthenticator(orqea);
    const runner = new GatewayDeferredRunner({
      agents,
      registry,
      orqea,
      auth,
      delegations: new OrqeaDelegationSource(orqea, FAKE_SERVICE_SECRET),
      links,
      models,
      state,
      switches,
      planQuota,
      alerts: { raise: (a) => void alerts.push(a) },
      logger,
      onReport: (r) => reports.push(r),
      ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
      ...(options.maxQueued !== undefined ? { maxQueued: options.maxQueued } : {}),
      graceMs: options.graceMs ?? 50,
    });
    runners.push(runner);
    const app = createApp({
      agents,
      registry,
      orqea,
      auth,
      links,
      models,
      conversations: new MemoryConversationStore(),
      state,
      runs: new RunRegistry(state),
      switches,
      dailyCap: new AgentDailyCap(state),
      planQuota,
      logger,
      secrets: SECRETS,
      deferredRunner: runner,
    });
    return { runner, app };
  };
  const first = instance();
  const s: Setup = {
    fake,
    world,
    state,
    provider,
    logger,
    switches,
    alerts,
    reports,
    runner: first.runner,
    app: first.app,
    instance,
    post: (agentId, body, app = first.app) =>
      request(app).post(`/agents/${agentId}/runs`).set("authorization", `Bearer ${SECRETS.runs}`).send(body),
    requests: (path, method) =>
      fake.requests.filter((r) => (typeof path === "string" ? r.path === path : path.test(r.path)) && (!method || r.method === method)).length,
    close: async () => {
      for (const r of runners) await r.close();
      await fake.close();
    },
  };
  current = s;
  return s;
}

const schedule = (key = "sched-2026-12-07", delegationId = "dg-1") => ({ trigger: "schedule", delegationId, idempotencyKey: key });
const eventBody = (event: Record<string, unknown>, key = "evt-0000001", delegationId = "dg-1") => ({
  trigger: "event",
  delegationId,
  idempotencyKey: key,
  event: { type: "card.created", boardId: String(IDS.boardAlice), cardId: String(IDS.taskAlice), source: "web", ...event },
});
const onlyReport = (s: Setup) => {
  expect(s.reports).toHaveLength(1);
  return s.reports[0]!;
};
const QUOTA = "/api/pod/ai-executions";

describe("exécuteur différé : exécution sous délégation", () => {
  it("schedule : délégation et jeton obtenus d'Orqea, contexte délégué, outils du déclencheur, quota décompté une fois", async () => {
    const s = await setup({
      script: [
        (req) => {
          // Le modèle voit les outils du déclencheur `schedule`, pas ceux de la conversation seulement.
          expect(req.options.tools.map((t) => t.name)).toEqual(["get_task", "list_lists", "touch_card"]);
          expect(req.options.userMessage).toContain("Déclencheur : schedule");
          return { toolCalls: [{ name: "touch_card", input: { boardId: IDS.boardAlice } }] };
        },
        { text: "Fait." },
      ],
    });
    const res = await s.post("relay", schedule());
    expect(res.status).toBe(202);
    expect(res.body.runId).toMatch(/^[0-9a-f-]{36}$/);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "completed", reason: "completed", modelTurns: 2, writes: 1, retryable: false });
    expect(touched).toEqual([{ boardId: IDS.boardAlice, writer: true }]);
    // Délégation obtenue avec le secret du Pod ; identité lue avec le jeton délégué ; quota une fois.
    expect(s.requests("/api/pod/delegations/dg-1/token", "POST")).toBe(1);
    expect(s.fake.requests.find((r) => r.path === "/api/user/me")?.userId).toBe(ALICE);
    expect(s.requests(QUOTA, "POST")).toBe(1);
    expect(s.alerts).toEqual([]);
  });

  it("n'écrit rien hors des writesWithoutConfirmation, ni avec un outil absent de la délégation", async () => {
    const s = await setup({
      delegations: [delegation({ writesWithoutConfirmation: [] }), delegation({ id: "dg-2", tools: ["get_task", "list_lists"] })],
      script: (req) =>
        req.toolResults.length === 0 ? { toolCalls: [{ name: "touch_card", input: { boardId: IDS.boardAlice } }] } : { text: "Rien." },
    });
    await s.post("relay", schedule("sched-a-0001")).expect(202);
    await s.post("relay", schedule("sched-b-0001", "dg-2")).expect(202);
    await s.runner.idle();
    expect(touched).toEqual([]);
    const refusals = s.provider.requests.flatMap((r) => r.toolResults).filter((r) => r.content.includes("not_allowed"));
    expect(refusals).toHaveLength(2);
  });

  it("idempotence : deux appels de même clé → une seule exécution, même sur deux instances", async () => {
    const s = await setup({ script: () => ({ text: "Fait." }) });
    const other = s.instance();
    const [a, b] = await Promise.all([s.post("relay", schedule()), s.post("relay", schedule(), other.app)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect([a, b].find((r) => r.status === 409)?.body.code).toBe("DUPLICATE_RUN");
    await s.runner.idle();
    await other.runner.idle();
    expect(s.reports).toHaveLength(1);
    expect(s.provider.requests).toHaveLength(1);
    expect(s.requests(QUOTA)).toBe(1);
    // Rejoué plus tard : toujours refusé, rien n'est relancé.
    expect((await s.post("relay", schedule())).status).toBe(409);
    // L'exécuteur lui-même ne relance pas une clé acceptée, même appelé hors de la route.
    const direct = await s.runner.enqueue({
      agentId: "relay",
      trigger: "schedule",
      delegationId: "dg-1",
      idempotencyKey: "sched-2026-12-07",
      event: null,
      correlationId: "corr-direct-0001",
    });
    expect(direct.duplicate).toBe(true);
    await s.runner.idle();
    expect(s.reports).toHaveLength(1);
  });

  it("event : un événement hors des boards (ou de la liste) délégués ne déclenche rien", async () => {
    const s = await setup({ delegations: [delegation(), delegation({ id: "dg-list", listId: 111 })] });
    await s.post("relay", eventBody({ boardId: String(IDS.boardShared) })).expect(202);
    await s.post("relay", eventBody({ listId: "112" }, "evt-0000002", "dg-list")).expect(202);
    await s.runner.idle();
    expect(s.reports.map((r) => [r.status, r.reason])).toEqual([
      ["skipped", "board_not_delegated"],
      ["skipped", "list_not_delegated"],
    ]);
    expect(s.provider.requests).toHaveLength(0);
    expect(s.requests(QUOTA)).toBe(0);
    expect(s.world.delegationStops ?? []).toEqual([]);
  });

  it("event : la consigne ne porte que les faits typés de l'événement", async () => {
    const s = await setup({ script: () => ({ text: "Vu." }) });
    await s.post("relay", eventBody({ listId: "111", revision: 3, actor: String(ALICE) })).expect(202);
    await s.runner.idle();
    expect(onlyReport(s).status).toBe("completed");
    const message = s.provider.requests[0]!.options.userMessage;
    expect(message).toContain('"type":"card.created"');
    expect(message).not.toContain("Rédiger le plan"); // jamais le contenu de la carte
  });
});

describe("exécuteur différé : arrêts propres", () => {
  it.each([
    ["révoquée", "revoked", "delegation_revoked"],
    ["expirée", "expired", "delegation_expired"],
  ] as const)("délégation %s : rien n'est exécuté, l'arrêt est signalé à Orqea", async (_label, status, reason) => {
    const s = await setup({ delegations: [delegation({ status })] });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "stopped", reason, modelTurns: 0 });
    expect(s.world.delegationStops).toEqual([{ delegationId: "dg-1", agentId: "relay", reason }]);
    expect(s.provider.requests).toHaveLength(0);
    expect(s.requests(QUOTA)).toBe(0);
    expect(s.alerts).toEqual([]);
  });

  it("délégation inconnue ou d'un autre agent : arrêt, rien n'est exécuté", async () => {
    const s = await setup({ delegations: [delegation({ agentId: "custom" })] });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "stopped", reason: "delegation_missing" });
    expect(s.provider.requests).toHaveLength(0);
  });

  it("jeton délégué révoqué : arrêt propre", async () => {
    const s = await setup({ world: (w) => void (w.tokens[DELEG_TOKEN] = { userId: ALICE, status: "revoked" }) });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "stopped", reason: "delegation_revoked" });
    expect(s.world.delegationStops?.map((x) => x.reason)).toEqual(["delegation_revoked"]);
  });

  it("révoquée en cours d'exécution : l'outil suivant est refusé par Orqea, arrêt sans écriture", async () => {
    let world: FakeWorld | null = null;
    const s = await setup({
      script: [
        () => {
          world!.tokens[DELEG_TOKEN] = { userId: ALICE, status: "revoked" };
          return { toolCalls: [{ name: "get_task", input: { taskId: IDS.taskAlice } }] };
        },
        { toolCalls: [{ name: "touch_card", input: { boardId: IDS.boardAlice } }] },
      ],
    });
    world = s.world;
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "stopped", reason: "delegation_revoked" });
    expect(touched).toEqual([]);
  });

  it("board perdu (l'auteur n'en est plus membre) : arrêt propre signalé, rien n'est exécuté", async () => {
    const s = await setup({ world: (w) => void (w.boards.find((b) => b.id === IDS.boardAlice)!.members = []) });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "stopped", reason: "board_access_lost" });
    expect(s.world.delegationStops?.map((x) => x.reason)).toEqual(["board_access_lost"]);
    expect(s.provider.requests).toHaveLength(0);
    expect(s.requests(QUOTA)).toBe(0);
  });

  it("une délégation qu'Orqea attribue à un autre utilisateur que le porteur du jeton est refusée", async () => {
    const s = await setup({ delegations: [delegation({ userId: 202 })] });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "failed", reason: "delegation_mismatch" });
    expect(s.provider.requests).toHaveLength(0);
    expect(s.alerts.map((a) => a.reason)).toEqual(["delegation_mismatch"]);
  });
});

describe("exécuteur différé : interrupteur, quota, plafonds, alertes", () => {
  it("agent coupé : la route refuse ; coupé après acceptation, rien n'est exécuté et la clé est rendue", async () => {
    const s = await setup({ script: () => ({ text: "Fait." }) });
    await s.switches.set("relay", false);
    expect((await s.post("relay", schedule())).status).toBe(503);
    await s.switches.set("relay", true);
    // Coupé entre l'acceptation et l'exécution (file d'attente) : sauté, rejouable.
    await s.runner.enqueue({ agentId: "relay", trigger: "schedule", delegationId: "dg-1", idempotencyKey: "sched-x-0001", event: null, correlationId: "corr-x-00001" });
    await s.switches.set("relay", false);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "skipped", reason: "agent_disabled", retryable: true });
    expect(s.alerts).toEqual([]);
    await s.switches.set("relay", true);
    expect((await s.post("relay", schedule("sched-x-0001"))).status).toBe(202);
    await s.runner.idle();
    expect(s.reports.map((r) => r.status)).toEqual(["skipped", "completed"]);
  });

  it("agent coupé en cours d'exécution : plus d'écriture ni de tour du modèle", async () => {
    let s: Setup | null = null;
    s = await setup({
      script: [
        () => {
          void s!.switches.set("relay", false);
          return { toolCalls: [{ name: "touch_card", input: { boardId: IDS.boardAlice } }] };
        },
        { text: "Fait." },
      ],
    });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "skipped", reason: "agent_disabled", retryable: false });
    expect(touched).toEqual([]);
    expect(s.provider.requests).toHaveLength(1);
  });

  it("quota IA épuisé : rien n'est demandé au modèle, alerte « quota »", async () => {
    const s = await setup({ delegations: [delegation({ userId: CAROL, token: CAROL_TOKEN, boardIds: [41] })] });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "failed", reason: "quota_exceeded", modelTurns: 0 });
    expect(s.provider.requests).toHaveLength(0);
    expect(s.alerts).toEqual([expect.objectContaining({ kind: "deferred_quota_exhausted", agentId: "relay", trigger: "schedule", reason: "quota_exceeded" })]);
  });

  it("quota épuisé à chaque lot : une seule alerte par délégation, chaque échec reste rapporté", async () => {
    const s = await setup({ delegations: [delegation({ userId: CAROL, token: CAROL_TOKEN, boardIds: [41] })] });
    for (const key of ["sched-q-0001", "sched-q-0002", "sched-q-0003"]) {
      await s.post("relay", schedule(key)).expect(202);
      await s.runner.idle();
    }
    expect(s.reports.map((r) => r.reason)).toEqual(["quota_exceeded", "quota_exceeded", "quota_exceeded"]);
    expect(s.alerts).toEqual([expect.objectContaining({ kind: "deferred_quota_exhausted", agentId: "relay", reason: "quota_exceeded" })]);
  });

  it("une exécution qui n'appelle pas le modèle ne consomme pas de quota", async () => {
    handler = async () => ({ status: "skipped", reason: "nothing_to_do" });
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom" })] });
    await s.post("custom", schedule("sched-c-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "skipped", reason: "nothing_to_do" });
    expect(s.requests(QUOTA)).toBe(0);
  });

  it("plafond de jetons compté sur toute l'exécution (deux sessions du modèle) : arrêt, sans écriture", async () => {
    handler = async (input) => {
      const drain = async (message: string) => {
        const run = runAgent({
          agent: input.agent,
          ctx: input.ctx,
          input: message,
          toolset: input.toolset(),
          model: input.model,
          linkPolicy: input.linkPolicy,
          signal: input.signal,
        });
        for (;;) {
          const step = await run.next();
          if (step.done) return step.value;
        }
      };
      await drain("première passe");
      await drain("seconde passe");
      return { status: "completed" };
    };
    const s = await setup({
      delegations: [delegation({ id: "dg-c", agentId: "custom" })],
      script: [
        { text: "Brouillon.", usage: { inputTokens: 500, outputTokens: 100 } },
        { toolCalls: [{ name: "touch_card", input: { boardId: IDS.boardAlice } }], usage: { inputTokens: 400, outputTokens: 100 } },
        { text: "Jamais atteint." },
      ],
    });
    await s.post("custom", schedule("sched-t-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "failed", reason: "token_budget", tokensIn: 900, tokensOut: 200 });
    expect(touched).toEqual([]);
    expect(s.provider.requests).toHaveLength(2);
    expect(s.alerts.map((a) => [a.kind, a.reason])).toEqual([["deferred_run_failed", "token_budget"]]);
  });

  it("plafond de temps : un traitement qui ne rend pas la main est abandonné, ses outils refusés", async () => {
    let late: Promise<unknown> | null = null;
    let signal: AbortSignal | null = null;
    handler = (input) =>
      new Promise((resolve) => {
        signal = input.signal;
        late = new Promise((r) => setTimeout(r, 150)).then(() =>
          input.toolset(["touch_card"]).execute({ callId: "c1", name: "touch_card", input: { boardId: IDS.boardAlice } }, { ctx: input.ctx, signal: new AbortController().signal, logger: input.logger, timeoutMs: 1_000 }),
        );
        void late.then(() => resolve({ status: "completed" }));
      });
    const s = await setup({
      delegations: [delegation({ id: "dg-c", agentId: "custom" })],
      agents: [RELAY, { ...CUSTOM, limits: { maxTotalTokens: 1_000, maxDurationMs: 50 } }],
      graceMs: 10,
    });
    await s.post("custom", schedule("sched-slow-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "failed", reason: "time_budget" });
    const result = (await late) as unknown as { outcome: string };
    expect(result.outcome).toBe("denied");
    expect(touched).toEqual([]);
    expect(s.alerts.map((a) => a.reason)).toEqual(["time_budget"]);
    // La raison de l'abandon est un `DeferredAbort` exporté par le socle : un traitement peut la reconnaître.
    const reason: unknown = (signal as AbortSignal | null)?.reason;
    expect(isDeferredAbort(reason)).toBe(true);
    expect((reason as { reason: string }).reason).toBe("time_budget");
  });

  it("Orqea indisponible : échec signalé, clé rendue, le même déclenchement est rejouable", async () => {
    const s = await setup({ script: () => ({ text: "Fait." }) });
    s.fake.setDown(true);
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "failed", reason: "orqea_unavailable", retryable: true });
    expect(s.alerts).toEqual([expect.objectContaining({ kind: "deferred_run_failed", reason: "orqea_unavailable", retryable: true })]);
    expect(await s.state.get(deferredRunKey("relay", "sched-2026-12-07"))).toBeNull();
    s.fake.setDown(false);
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    expect(s.reports.map((r) => r.status)).toEqual(["failed", "completed"]);
  });

  it("file pleine : 503 rejouable, clé rendue", async () => {
    handler = () => new Promise((resolve) => setTimeout(() => resolve({ status: "completed" }), 30));
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom" })], concurrency: 1, maxQueued: 0 });
    await s.post("custom", schedule("sched-1-0001", "dg-c")).expect(202);
    const busy = await s.post("custom", schedule("sched-2-0001", "dg-c"));
    expect(busy.status).toBe(503);
    expect(busy.body).toEqual({ code: "DEFERRED_BUSY", retryable: true });
    await s.runner.idle();
    await s.post("custom", schedule("sched-2-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(s.reports.map((r) => r.status)).toEqual(["completed", "completed"]);
  });

  it("journalise l'issue sans jeton ni contenu", async () => {
    const s = await setup({
      script: [{ toolCalls: [{ name: "get_task", input: { taskId: IDS.taskAlice } }] }, { text: "La carte « Rédiger le plan Alpha »." }],
    });
    await s.post("relay", schedule()).expect(202);
    await s.runner.idle();
    const all = s.logger.lines.join("\n");
    expect(all).toContain('"event":"deferred.run"');
    expect(all).not.toContain(DELEG_TOKEN);
    expect(all).not.toContain(FAKE_SERVICE_SECRET);
    expect(all).not.toContain("Rédiger le plan");
  });
});

describe("exécuteur différé : traitement propre à l'agent (runDeferred)", () => {
  it("reçoit le contexte délégué, les outils de son déclencheur, un magasin de clés partagé", async () => {
    let seen: DeferredRunInput | null = null;
    handler = async (input) => {
      seen = input;
      expect(await input.store.claim("periode:2026-W49", 60_000)).toBe(true);
      expect(await input.store.claim("periode:2026-W49", 60_000)).toBe(false);
      await input.store.complete("periode:2026-W49");
      expect(await input.store.isDone("periode:2026-W49")).toBe(true);
      expect(() => input.toolset(["list_boards"])).toThrow(/hors de ses outils/);
      const lists = await input.orqea.get("listLists", { boardId: IDS.boardAlice });
      expect(lists).toBeTruthy();
      return { status: "completed", reason: "deposited" };
    };
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom", options: { "custom.cadence": "weekly", "custom.hour": 9 } })] });
    await s.post("custom", schedule("sched-h-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(onlyReport(s)).toMatchObject({ status: "completed", reason: "deposited" });
    const input = seen as DeferredRunInput | null;
    expect(input?.agent).toMatchObject({ id: "custom", systemPromptText: "Agent à traitement différé propre." });
    expect(input?.ctx).toMatchObject({ agentId: "custom", trigger: "schedule", user: { id: String(ALICE) } });
    expect(input?.ctx.delegation).toMatchObject({ id: "dg-c", boardIds: [String(IDS.boardAlice)], options: { "custom.cadence": "weekly", "custom.hour": 9 } });
    expect(input?.toolset().specs.map((t) => t.name)).toEqual(["get_task", "list_lists", "touch_card"]);
    expect(await s.state.get(`${agentKeysPrefix(String(ALICE))}custom:periode:2026-W49`)).toBe("done");
    expect(JSON.stringify(input?.ctx)).not.toContain(DELEG_TOKEN);
  });

  it("magasin d'un agent : clés gardées 90 jours au plus, effacées avec le compte de leur auteur seulement", async () => {
    handler = async (input) => {
      expect(await input.store.claim("periode:2026-W50", 60_000)).toBe(true);
      await input.store.complete("periode:2026-W50");
      return { status: "completed", reason: "deposited" };
    };
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom" })] });
    await s.post("custom", schedule("sched-e-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(AGENT_KEY_DONE_TTL_S).toBeLessThanOrEqual(RETENTION_DAYS * 86_400);
    const alice = `${agentKeysPrefix(String(ALICE))}custom:periode:2026-W50`;
    const carol = `${agentKeysPrefix(String(CAROL))}custom:periode:2026-W50`;
    expect(await s.state.get(alice)).toBe("done");
    await s.state.set(carol, "done");
    await request(s.app).delete(`/users/${ALICE}/data`).set("authorization", "Bearer mauvais-secret").expect(401);
    const res = await request(s.app).delete(`/users/${ALICE}/data`).set("authorization", `Bearer ${SECRETS.erasure}`).expect(200);
    expect(res.body).toMatchObject({ deferredKeys: 1 });
    expect(await s.state.get(alice)).toBeNull();
    expect(await s.state.get(carol)).toBe("done");
  });

  it("une issue mal formée ou une exception est un échec signalé", async () => {
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom" })] });
    handler = async () => ({ status: "done" }) as never;
    await s.post("custom", schedule("sched-i1-0001", "dg-c")).expect(202);
    await s.runner.idle();
    handler = async () => {
      throw new Error("contenu secret de carte");
    };
    await s.post("custom", schedule("sched-i2-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(s.reports.map((r) => r.reason)).toEqual(["invalid_outcome", "handler_error"]);
    expect(s.logger.lines.join("\n")).not.toContain("contenu secret");
  });

  it("jeton refusé en cours de traitement (outil ou lecture) : arrêt propre signalé, quoi que rende l'agent", async () => {
    let world: FakeWorld | null = null;
    const seen: string[] = [];
    handler = async (input) => {
      world!.tokens[DELEG_TOKEN] = { userId: ALICE, status: "revoked" };
      const tools = input.toolset(["get_task", "touch_card"]);
      const env = { ctx: input.ctx, signal: input.signal, logger: input.logger, timeoutMs: 5_000 };
      seen.push((await tools.execute({ callId: "c1", name: "get_task", input: { taskId: IDS.taskAlice } }, env)).outcome);
      seen.push((await tools.execute({ callId: "c2", name: "touch_card", input: { boardId: IDS.boardAlice } }, env)).outcome);
      return { status: "failed", reason: "deposit_failed", retryable: true };
    };
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom" })] });
    world = s.world;
    await s.post("custom", schedule("sched-r-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(seen).toEqual(["unauthorized", "denied"]);
    expect(touched).toEqual([]);
    expect(onlyReport(s)).toMatchObject({ status: "stopped", reason: "delegation_revoked", retryable: false });
    expect(s.world.delegationStops).toEqual([{ delegationId: "dg-c", agentId: "custom", reason: "delegation_revoked" }]);
    expect(s.alerts).toEqual([]);

    handler = async (input) => {
      world!.tokens[DELEG_TOKEN] = { userId: ALICE, status: "revoked" };
      await input.orqea.get("listLists", { boardId: IDS.boardAlice }).catch(() => undefined);
      return { status: "completed" };
    };
    world.tokens[DELEG_TOKEN] = { userId: ALICE, status: "ok" };
    world.delegations![0]!.status = "active";
    await s.post("custom", schedule("sched-r-0002", "dg-c")).expect(202);
    await s.runner.idle();
    expect(s.reports[1]).toMatchObject({ status: "stopped", reason: "delegation_revoked" });
  });

  it("l'arrêt demandé par l'agent est signalé à Orqea", async () => {
    handler = async () => ({ status: "stopped", reason: "schedule_invalid" });
    const s = await setup({ delegations: [delegation({ id: "dg-c", agentId: "custom" })] });
    await s.post("custom", schedule("sched-s-0001", "dg-c")).expect(202);
    await s.runner.idle();
    expect(s.world.delegationStops).toEqual([{ delegationId: "dg-c", agentId: "custom", reason: "schedule_invalid" }]);
  });
});

describe("délégations : lecture de la réponse d'Orqea et configuration", () => {
  it("ne garde que les champs connus, validés", () => {
    const grant = parseDelegationGrant({
      token: "tok_abc_0123456789",
      delegation: {
        id: 7,
        agentId: "echo",
        userId: 101,
        boardIds: [42, "42", 43],
        listId: 4,
        tools: ["collect_activity"],
        writesWithoutConfirmation: [],
        options: { "echo.template": "week" },
        secret: "jamais",
      },
    });
    expect(grant).toEqual({
      token: "tok_abc_0123456789",
      userId: "101",
      delegation: { id: "7", agentId: "echo", boardIds: ["42", "43"], listId: "4", tools: ["collect_activity"], writesWithoutConfirmation: [], options: { "echo.template": "week" } },
    });
    expect(parseDelegationGrant({ token: "x", delegation: {} })).toBeNull();
    // Date de création, ramenée en UTC ; les gestes d'un outil vivent dans `options` (Tamis : `tamis.gestes`).
    const tamis = parseDelegationGrant({
      token: "tok_abc_0123456789",
      delegation: {
        id: 8,
        agentId: "tamis",
        boardIds: [42],
        tools: ["apply_triage"],
        writesWithoutConfirmation: ["apply_triage"],
        createdAt: "2026-12-01T10:00:00+01:00",
        options: { "tamis.gestes": "label,move_same_board" },
      },
    });
    expect(tamis?.delegation).toMatchObject({
      writesWithoutConfirmation: ["apply_triage"],
      createdAt: "2026-12-01T09:00:00.000Z",
      options: { "tamis.gestes": "label,move_same_board" },
    });
    const base = tamis!.delegation;
    // writesWithoutConfirmation : noms d'outils seulement, toute autre forme refuse la délégation entière.
    for (const bad of ["apply_triage:label", "apply_triage:", "apply_triage:Label", "apply_triage:a:b", "Apply:x", "apply_triage:" + "x".repeat(40)]) {
      expect(parseDelegationGrant({ token: "tok_abc_0123456789", delegation: { ...base, writesWithoutConfirmation: [bad] } })).toBeNull();
    }
    for (const bad of ["hier", "2026-12-01", "2026-13-40T00:00:00Z"]) {
      expect(parseDelegationGrant({ token: "tok_abc_0123456789", delegation: { ...base, createdAt: bad } })).toBeNull();
    }
    expect(parseDelegationGrant({ token: "tok_abc_0123456789", delegation: { ...base, createdAt: null } })?.delegation).not.toHaveProperty("createdAt");
    expect(parseDelegationGrant({ token: "tok_abc_0123456789", delegation: { ...grant!.delegation, boardIds: ["../x"] } })).toBeNull();
    expect(parseDelegationGrant({ token: "tok_abc_0123456789", delegation: { ...grant!.delegation, options: { "echo.texte": "x".repeat(201) } } })).toBeNull();
  });

  it("ORQEA_POD_SERVICE_SECRET : 32 caractères au moins, distinct des autres secrets", () => {
    const base = { ORQEA_API_URL: "http://orqea:3000", ORQEA_PUBLIC_URL: "https://orqea.test", ANTHROPIC_API_KEY: "sk-test", POD_RUNS_SECRET: SECRETS.runs };
    expect(loadConfig({ ...base, ORQEA_POD_SERVICE_SECRET: FAKE_SERVICE_SECRET }).orqeaServiceSecret).toBe(FAKE_SERVICE_SECRET);
    expect(() => loadConfig({ ...base, ORQEA_POD_SERVICE_SECRET: "court" })).toThrow(/32/);
    expect(() => loadConfig({ ...base, ORQEA_POD_SERVICE_SECRET: SECRETS.runs })).toThrow(/propre secret/);
    expect(loadConfig(base).deferredConcurrency).toBe(4);
  });
});
