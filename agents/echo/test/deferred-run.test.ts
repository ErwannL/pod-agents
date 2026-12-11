/**
 * Écho V3 branché, de bout en bout et sans modèle : `POST /agents/echo/runs` (déclencheur `schedule`)
 * → exécuteur différé de la passerelle (`GatewayDeferredRunner`) → `runEchoDeferred` → rédaction
 * vérifiée (modèle scripté) → dépôt par les outils `delegated`, contre le faux Orqea partagé
 * (`evals/support/fakeOrqea.ts`), qui sert aussi les routes de service des délégations.
 */

import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  EnvAiSourceProvider,
  ModelResolver,
  OrqeaClient,
  createLinkPolicy,
  createMemoryLogger,
  createScriptedProvider,
  loadAgent,
  type Delegation,
  type LoadedAgent,
  type ScriptStep,
  type ScriptedRequest,
  type ScriptedTurn,
} from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import {
  AgentDailyCap,
  AgentSwitchboard,
  GatewayDeferredRunner,
  MemoryConversationStore,
  MemorySharedState,
  OrqeaDelegationSource,
  OrqeaPlanQuota,
  PodAuthenticator,
  RunRegistry,
  createApp,
  type DeferredRunReport,
  type PodAlert,
} from "@pod/gateway";
import { createDefaultRegistry, type CollectActivityData } from "@pod/tools";
import { renderReferenceReport } from "../../../evals/echo/reference-report.ts";
import { FAKE_SERVICE_SECRET, startFakeOrqea, type FakeDelegation, type FakeOrqea, type FakeWorld } from "../../../evals/support/fakeOrqea.ts";
import echo from "../agent.ts";
import { scheduleFromDelegation } from "../src/scheduled.ts";

const ALICE = 101;
const BOB = 202;
const SITE = 11;
const BOB_BOARD = 21;
const REPORTS_LIST = 113;
const DELEG_TOKEN = "tok_echo_delegation_alice_0123456789";
const RUNS_SECRET = "runs-secret-echo-0123456789-0123456789";
/** Mardi 8 décembre 2026, 9 h à Paris : la dernière échéance (lundi 7, 9 h) couvre la semaine du 30 novembre au 6 décembre. */
const NOW = new Date("2026-12-08T08:00:00.000Z");
const PERIOD_KEY = "echo:scheduled-report:sr-1:2026-11-30:2026-12-06";
const QUOTA = "/api/pod/ai-executions";
const FACTS = "/api/mcp/activity-facts";

const OPTIONS = {
  "echo.schedule_id": "sr-1",
  "echo.board_id": String(SITE),
  "echo.template": "week",
  "echo.cadence": "weekly",
  "echo.weekday": 1,
  "echo.hour": 9,
  "echo.minute": 0,
  "echo.timezone": "Europe/Paris",
  "echo.delivery": "card",
  "echo.list_id": String(REPORTS_LIST),
};

function world(): FakeWorld {
  return {
    users: [
      { id: ALICE, username: "alice", locale: "fr", timeZone: "Europe/Paris", plan: "pro" },
      { id: BOB, username: "bob", locale: "fr", timeZone: "Europe/Paris", plan: "pro" },
    ],
    tokens: { [DELEG_TOKEN]: { userId: ALICE, status: "ok" } },
    boards: [
      {
        id: SITE,
        title: "Site vitrine",
        members: [ALICE],
        lists: [
          { id: 111, title: "À faire", position: 1 },
          { id: 112, title: "En cours", position: 2 },
          { id: REPORTS_LIST, title: "Comptes rendus", position: 3 },
        ],
        labels: [],
        priorities: [],
      },
      { id: BOB_BOARD, title: "Board de Bob", members: [BOB], lists: [{ id: 211, title: "À faire", position: 1 }], labels: [], priorities: [] },
    ],
    tasks: [
      { id: 1101, boardId: SITE, listId: 112, title: "Page tarifs", assignees: [ALICE] },
      { id: 1102, boardId: SITE, listId: 111, title: "Formulaire de contact", assignees: [ALICE] },
    ],
    activity: [
      { boardId: SITE, type: "card.created", at: "2026-12-01T09:00:00.000Z", actorId: ALICE, taskId: 1101 },
      { boardId: SITE, type: "card.moved", at: "2026-12-02T10:00:00.000Z", actorId: ALICE, taskId: 1101, fromList: "À faire", toList: "En cours" },
      { boardId: SITE, type: "comment.added", at: "2026-12-03T11:00:00.000Z", actorId: ALICE, taskId: 1102, details: "DETAILS-SECRET texte" },
    ],
    notifications: [],
    timeEntries: [],
    timers: [],
  };
}

function delegation(overrides: Partial<FakeDelegation> = {}): FakeDelegation {
  return {
    id: "dg-echo-1",
    agentId: "echo",
    userId: ALICE,
    token: DELEG_TOKEN,
    boardIds: [SITE],
    tools: ["collect_activity", "deposit_report_card", "notify_author"],
    writesWithoutConfirmation: ["deposit_report_card", "notify_author"],
    options: { ...OPTIONS },
    status: "active",
    ...overrides,
  };
}

/** Le modèle collecte le board et la période qu'il lit dans la consigne. */
const collect = (req: ScriptedRequest): ScriptedTurn => {
  const period = /du (\d{4}-\d{2}-\d{2}) au (\d{4}-\d{2}-\d{2})/.exec(req.options.userMessage);
  const board = /boardId (\d+)/.exec(req.options.userMessage);
  return { toolCalls: [{ name: "collect_activity", input: { boardId: board?.[1], from: period?.[1], to: period?.[2] } }] };
};

/** Le rapport de référence, construit sur le résultat de la collecte : il passe le vérificateur. */
const reference = (req: ScriptedRequest): ScriptedTurn => {
  const result = req.toolResults.find((r) => !r.isError);
  if (!result) throw new Error("aucun résultat d'outil reçu");
  return { text: renderReferenceReport(JSON.parse(result.content) as CollectActivityData, "Compte rendu") };
};

let agent: LoadedAgent;
beforeAll(async () => {
  agent = await loadAgent(echo, fileURLToPath(new URL("../", import.meta.url)));
});

interface Setup {
  fake: FakeOrqea;
  world: FakeWorld;
  state: MemorySharedState;
  provider: ReturnType<typeof createScriptedProvider>;
  logger: ReturnType<typeof createMemoryLogger>;
  runner: GatewayDeferredRunner;
  reports: DeferredRunReport[];
  alerts: PodAlert[];
  trigger(key: string, delegationId?: string): request.Test;
  requests(path: string, method?: string): number;
  close(): Promise<void>;
}

let current: Setup | null = null;
afterEach(async () => {
  await current?.close();
  current = null;
});

async function setup(options: { script?: ScriptStep[]; delegations?: FakeDelegation[]; world?: (w: FakeWorld) => void } = {}): Promise<Setup> {
  const w = world();
  w.delegations = options.delegations ?? [delegation()];
  options.world?.(w);
  const fake = await startFakeOrqea(w);
  const logger = createMemoryLogger("debug");
  const orqea = new OrqeaClient({ baseUrl: fake.url, logger });
  const state = new MemorySharedState();
  const provider = createScriptedProvider(options.script ?? [collect, reference]);
  const registry = createDefaultRegistry();
  const links = createLinkPolicy({ publicOrigin: "https://orqea.test" });
  const models = new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: true, hasOrqeaAuto: false }), anthropic: provider });
  const auth = new PodAuthenticator(orqea);
  const switches = new AgentSwitchboard(state, [], () => NOW.getTime());
  const planQuota = new OrqeaPlanQuota(orqea, null);
  const reports: DeferredRunReport[] = [];
  const alerts: PodAlert[] = [];
  const runner = new GatewayDeferredRunner({
    agents: [agent],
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
    now: () => NOW,
    onReport: (r) => reports.push(r),
  });
  const app = createApp({
    agents: [agent],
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
    secrets: { runs: RUNS_SECRET },
    deferredRunner: runner,
  });
  const s: Setup = {
    fake,
    world: w,
    state,
    provider,
    logger,
    runner,
    reports,
    alerts,
    trigger: (key, delegationId = "dg-echo-1") =>
      request(app).post("/agents/echo/runs").set("authorization", `Bearer ${RUNS_SECRET}`).send({ trigger: "schedule", delegationId, idempotencyKey: key }),
    requests: (path, method) => fake.requests.filter((r) => r.path === path && (!method || r.method === method)).length,
    close: async () => {
      await runner.close();
      await fake.close();
    },
  };
  current = s;
  return s;
}

const deposits = (s: Setup) => s.world.deposits ?? [];

describe("Écho V3 : rapport programmé déclenché par Orqea (POST /agents/echo/runs, schedule)", () => {
  it("dépose le rapport vérifié dans la carte « Compte rendu », sous délégation, quota décompté une fois", async () => {
    const s = await setup();
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();

    expect(s.reports).toEqual([expect.objectContaining({ agentId: "echo", trigger: "schedule", status: "completed", reason: "report_deposited", writes: 1 })]);
    expect(deposits(s)).toEqual([
      expect.objectContaining({
        kind: "card",
        userId: ALICE,
        boardId: SITE,
        listId: REPORTS_LIST,
        title: "Compte rendu « Semaine » du 2026-11-30 au 2026-12-06",
        idempotencyKey: PERIOD_KEY,
      }),
    ]);
    // La collecte porte sur le board délégué et la période de l'échéance ; le texte vient des faits.
    expect(s.fake.requests.filter((r) => r.path === FACTS).map((r) => r.query)).toEqual([
      expect.objectContaining({ boardId: String(SITE), from: "2026-11-30", to: "2026-12-06", timezone: "Europe/Paris" }),
    ]);
    expect(deposits(s)[0]?.text).toContain("Page tarifs");
    expect(deposits(s)[0]?.text).not.toContain("DETAILS-SECRET");
    // Le modèle ne voit que la collecte ; ni le jeton délégué ni le secret de service ne lui parviennent.
    expect(s.provider.requests[0]?.options.tools.map((t) => t.name)).toEqual(["collect_activity"]);
    expect(JSON.stringify(s.provider.requests)).not.toContain(DELEG_TOKEN);
    expect(s.requests(QUOTA)).toBe(1);
    expect(await s.state.get(`agent-key:u${ALICE}:echo:${PERIOD_KEY}`)).toBe("done");
    expect(s.world.delegationStops ?? []).toEqual([]);
    expect(s.alerts).toEqual([]);
    const logs = s.logger.lines.join("\n");
    expect(logs).not.toContain(DELEG_TOKEN);
    expect(logs).not.toContain("Page tarifs");
  });

  it("rejoué : le même déclenchement ne dépose rien de plus ; un autre déclenchement de la même période non plus", async () => {
    const s = await setup();
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();
    expect(deposits(s)).toHaveLength(1);

    // Même clé d'Orqea : refusé par la route, rien n'est exécuté.
    await s.trigger("echo-sr-1-2026-12-07").expect(409);
    // Autre clé (rattrapage d'Orqea, redémarrage) : la période est déjà faite.
    await s.trigger("echo-sr-1-2026-12-07-retry").expect(202);
    await s.runner.idle();

    expect(s.reports.map((r) => [r.status, r.reason])).toEqual([
      ["completed", "report_deposited"],
      ["skipped", "period_done"],
    ]);
    expect(deposits(s)).toHaveLength(1);
    expect(s.provider.requests).toHaveLength(2);
    expect(s.requests(QUOTA)).toBe(1);
  });

  it("délégation révoquée : aucun dépôt, la programmation est arrêtée", async () => {
    const s = await setup({ delegations: [delegation({ status: "revoked" })] });
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();

    expect(s.reports).toEqual([expect.objectContaining({ status: "stopped", reason: "delegation_revoked", modelTurns: 0 })]);
    expect(s.world.delegationStops).toEqual([{ delegationId: "dg-echo-1", agentId: "echo", reason: "delegation_revoked" }]);
    expect(deposits(s)).toEqual([]);
    expect(s.provider.requests).toHaveLength(0);
    expect(s.requests(QUOTA)).toBe(0);
  });

  it("délégation révoquée pendant la rédaction : aucun dépôt, la programmation est arrêtée", async () => {
    let w: FakeWorld | null = null;
    const s = await setup({
      script: [
        (req) => {
          w!.tokens[DELEG_TOKEN] = { userId: ALICE, status: "revoked" };
          return collect(req);
        },
        reference,
      ],
    });
    w = s.world;
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();

    expect(s.reports).toEqual([expect.objectContaining({ status: "stopped", reason: "delegation_revoked", writes: 0 })]);
    expect(s.world.delegationStops?.map((x) => x.reason)).toEqual(["delegation_revoked"]);
    expect(deposits(s)).toEqual([]);
    expect(s.fake.requests.filter((r) => r.method === "POST" && r.path.startsWith("/api/mcp/"))).toEqual([]);
  });

  it("board hors délégation : rien n'est collecté ni déposé, la programmation est arrêtée", async () => {
    const s = await setup({ delegations: [delegation({ options: { ...OPTIONS, "echo.board_id": String(BOB_BOARD) } })] });
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();

    expect(s.reports).toEqual([expect.objectContaining({ status: "stopped", reason: "board_not_delegated", modelTurns: 0, toolCalls: 0 })]);
    expect(s.world.delegationStops?.map((x) => x.reason)).toEqual(["board_not_delegated"]);
    expect(deposits(s)).toEqual([]);
    expect(s.provider.requests).toHaveLength(0);
    expect(s.requests(FACTS)).toBe(0);
    expect(s.requests(QUOTA)).toBe(0);
    // Le board de B n'est jamais lu.
    expect(s.fake.requests.some((r) => r.path.includes(`/boards/${BOB_BOARD}/`))).toBe(false);
  });

  it("board perdu (l'auteur n'en est plus membre) : rien, la programmation est arrêtée", async () => {
    const s = await setup({ world: (w) => void (w.boards.find((b) => b.id === SITE)!.members = []) });
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();
    expect(s.reports).toEqual([expect.objectContaining({ status: "stopped", reason: "board_access_lost" })]);
    expect(deposits(s)).toEqual([]);
    expect(s.provider.requests).toHaveLength(0);
  });

  it("rapport encore fautif après la réécriture : rien dans la carte, l'auteur est notifié « non vérifié »", async () => {
    const bad = "Cette semaine, 987 cartes ont avancé.";
    const s = await setup({ script: [collect, { text: bad }, { text: bad }] });
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();

    expect(s.reports).toEqual([expect.objectContaining({ status: "completed", reason: "report_withheld" })]);
    expect(deposits(s)).toEqual([expect.objectContaining({ kind: "notification", userId: ALICE, boardId: SITE, unverified: true, idempotencyKey: PERIOD_KEY })]);
    expect(deposits(s)[0]?.title).toMatch(/non vérifié$/);
    expect(s.requests(`/api/mcp/boards/${SITE}/report-cards`)).toBe(0);
    // Une seule réécriture, sans outil.
    expect(s.provider.requests).toHaveLength(3);
    expect(s.provider.requests[2]?.options.tools).toEqual([]);
  });

  it("réglage du rapport invalide : arrêt signalé, rien n'est exécuté", async () => {
    const s = await setup({ delegations: [delegation({ options: { ...OPTIONS, "echo.template": "card_summary" } })] });
    await s.trigger("echo-sr-1-2026-12-07").expect(202);
    await s.runner.idle();
    expect(s.reports).toEqual([expect.objectContaining({ status: "stopped", reason: "schedule_invalid" })]);
    expect(s.world.delegationStops?.map((x) => x.reason)).toEqual(["schedule_invalid"]);
    expect(s.provider.requests).toHaveLength(0);
  });
});

describe("réglages du rapport programmé dans la délégation (options echo.*)", () => {
  const base: Delegation = {
    id: "dg-1",
    agentId: "echo",
    boardIds: ["42"],
    tools: ["collect_activity", "deposit_report_card", "notify_author"],
    writesWithoutConfirmation: ["deposit_report_card", "notify_author"],
  };
  const ctx = (options: Record<string, string | number | boolean>, patch: Partial<Delegation> = {}) =>
    createUserContext({
      token: "jeton-delegue-0123456789",
      user: { id: "7", locale: "fr", timeZone: "Europe/Brussels" },
      agentId: "echo",
      trigger: "schedule",
      delegation: { ...base, ...patch, options },
    });

  it("lit le rapport, l'auteur étant le porteur du jeton délégué", () => {
    expect(scheduleFromDelegation(ctx({ ...OPTIONS, "echo.board_id": "42" }))).toEqual({
      ok: true,
      schedule: {
        id: "sr-1",
        boardId: "42",
        authorUserId: "7",
        delegationId: "dg-1",
        template: "week",
        cadence: { kind: "weekly", weekday: 1 },
        hour: 9,
        minute: 0,
        timezone: "Europe/Paris",
        delivery: { kind: "card", listId: String(REPORTS_LIST) },
        status: "active",
      },
    });
  });

  it("valeurs par défaut : seul board délégué, liste de la délégation, minute 0, fuseau de l'auteur", () => {
    const parsed = scheduleFromDelegation(
      ctx({ "echo.schedule_id": "sr-2", "echo.template": "standup", "echo.cadence": "weekdays", "echo.hour": "8", "echo.delivery": "card" }, { listId: "4" }),
    );
    expect(parsed).toMatchObject({
      ok: true,
      schedule: { boardId: "42", cadence: { kind: "daily", weekdaysOnly: true }, hour: 8, minute: 0, timezone: "Europe/Brussels", delivery: { kind: "card", listId: "4" } },
    });
  });

  it.each([
    ["identifiant manquant", { ...OPTIONS, "echo.schedule_id": undefined }],
    ["identifiant hors format (clé d'unicité)", { ...OPTIONS, "echo.schedule_id": "sr 1/../x" }],
    ["résumé de carte (non programmable)", { ...OPTIONS, "echo.template": "card_summary" }],
    ["cadence inconnue", { ...OPTIONS, "echo.cadence": "monthly" }],
    ["heure manquante", { ...OPTIONS, "echo.hour": undefined }],
    ["heure hors bornes", { ...OPTIONS, "echo.hour": 24 }],
    ["fuseau inconnu", { ...OPTIONS, "echo.timezone": "Mars/Olympus" }],
    ["carte sans liste", { ...OPTIONS, "echo.list_id": undefined }],
    ["sprint sans début", { ...OPTIONS, "echo.cadence": "sprint", "echo.sprint_days": 14 }],
    ["dépôt inconnu", { ...OPTIONS, "echo.delivery": "email" }],
  ])("refuse : %s", (_label, options) => {
    const clean = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) as Record<string, string | number | boolean>;
    expect(scheduleFromDelegation(ctx(clean)).ok).toBe(false);
  });

  it("plusieurs boards délégués : le board du rapport est exigé", () => {
    const { "echo.board_id": _board, ...rest } = OPTIONS;
    expect(scheduleFromDelegation(ctx(rest, { boardIds: ["42", "43"] })).ok).toBe(false);
  });
});
