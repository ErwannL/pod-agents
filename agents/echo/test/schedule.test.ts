import type { Delegation, UserContext } from "@pod/core";
import { describe, expect, it } from "vitest";
import {
  CLAIM_TTL_MS,
  assertDepositInsideOrqea,
  buildDeposit,
  checkPreconditions,
  isOccurrenceDay,
  latestDueOccurrence,
  occurrenceOn,
  periodKey,
  planCatchUp,
  probeBoardAccess,
  reportPeriod,
  runScheduledReport,
  validateSchedule,
  type BoardAccess,
  type DelegationLookup,
  type DepositAction,
  type ScheduleStore,
  type ScheduledReport,
  type ScheduledRunDeps,
} from "../src/schedule.ts";
import type { VerificationResult } from "../src/verifier/index.ts";
import { ALICE, REVOKED_TOKEN, contextFor, fakeFor } from "./helpers.ts";

const WEEKLY: ScheduledReport = {
  id: "sr-1",
  boardId: "42",
  authorUserId: "1",
  delegationId: "dg-1",
  template: "week",
  cadence: { kind: "weekly", weekday: 1 },
  hour: 9,
  minute: 0,
  timezone: "Europe/Paris",
  delivery: { kind: "card", listId: "4" },
  status: "active",
};

/**
 * Délégation au format du socle : Orqea la frappe, la passerelle la porte dans `ctx.delegation`. Un
 * dépôt en carte exige aussi la notification à l'auteur (avis « non vérifié »).
 */
const DELEGATION: Delegation = {
  id: "dg-1",
  agentId: "echo",
  boardIds: ["42"],
  tools: ["collect_activity", "deposit_report_card", "notify_author"],
  writesWithoutConfirmation: ["deposit_report_card", "notify_author"],
};

/** Contexte qu'une exécution différée reçoit de la passerelle (jeton de la délégation). */
function scheduledContext(delegation: Delegation = DELEGATION, token: string = ALICE.token): UserContext {
  return contextFor(token, { userId: ALICE.id, trigger: "schedule", delegation });
}

const active = (delegation: Delegation = DELEGATION): DelegationLookup => ({ status: "active", ctx: scheduledContext(delegation) });

const VERIFIED: VerificationResult = { ok: true, issues: [], stats: { numbersChecked: 4, linksChecked: 3, cardsCollected: 3 } };
const UNVERIFIED: VerificationResult = {
  ok: false,
  issues: [{ code: "unknown_number", message: "Nombre absent des faits collectés : 12" }],
  stats: { numbersChecked: 4, linksChecked: 3, cardsCollected: 3 },
};

describe("échéances et périodes", () => {
  it("valide une programmation", () => {
    expect(validateSchedule(WEEKLY)).toEqual([]);
    expect(
      validateSchedule({ ...WEEKLY, hour: 24, timezone: "Lune/Base", cadence: { kind: "weekly", weekday: 8 } }),
    ).toEqual(["Heure invalide.", "Fuseau invalide.", "Jour de la semaine invalide."]);
    expect(validateSchedule({ ...WEEKLY, cadence: { kind: "sprint", lengthDays: 120, anchor: "2026-11-02" } })).toEqual([
      "Un sprint dure de 1 à 92 jours.",
    ]);
  });

  it("hebdomadaire du lundi : la semaine précédente, lundi à dimanche", () => {
    expect(isOccurrenceDay(WEEKLY, "2026-12-07")).toBe(true);
    expect(isOccurrenceDay(WEEKLY, "2026-12-08")).toBe(false);
    expect(reportPeriod(WEEKLY, "2026-12-07")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
  });

  it("quotidien des jours ouvrés : le lundi couvre vendredi à dimanche", () => {
    const daily: ScheduledReport = { ...WEEKLY, template: "standup", cadence: { kind: "daily", weekdaysOnly: true } };
    expect(isOccurrenceDay(daily, "2026-12-12")).toBe(false); // samedi
    expect(reportPeriod(daily, "2026-12-07")).toEqual({ from: "2026-12-04", to: "2026-12-06" });
    expect(reportPeriod(daily, "2026-12-08")).toEqual({ from: "2026-12-07", to: "2026-12-07" });
    const everyDay: ScheduledReport = { ...daily, cadence: { kind: "daily", weekdaysOnly: false } };
    expect(reportPeriod(everyDay, "2026-12-07")).toEqual({ from: "2026-12-06", to: "2026-12-06" });
  });

  it("sprint de deux semaines : chaque échéance couvre le sprint qui s'achève", () => {
    const sprint: ScheduledReport = { ...WEEKLY, cadence: { kind: "sprint", lengthDays: 14, anchor: "2026-11-02" } };
    expect(isOccurrenceDay(sprint, "2026-11-02")).toBe(false);
    expect(isOccurrenceDay(sprint, "2026-11-16")).toBe(true);
    expect(isOccurrenceDay(sprint, "2026-11-23")).toBe(false);
    expect(reportPeriod(sprint, "2026-11-30")).toEqual({ from: "2026-11-16", to: "2026-11-29" });
  });

  it("place l'échéance à l'heure locale, heure d'été comprise", () => {
    expect(occurrenceOn(WEEKLY, "2026-12-07").at.toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(occurrenceOn(WEEKLY, "2026-06-01").at.toISOString()).toBe("2026-06-01T07:00:00.000Z");
  });

  it("donne une clé d'unicité par période", () => {
    expect(periodKey(WEEKLY, { from: "2026-11-30", to: "2026-12-06" })).toBe(
      "echo:scheduled-report:sr-1:2026-11-30:2026-12-06",
    );
    expect(occurrenceOn(WEEKLY, "2026-12-07").key).toBe("echo:scheduled-report:sr-1:2026-11-30:2026-12-06");
  });

  it("trouve la dernière échéance passée", () => {
    expect(latestDueOccurrence(WEEKLY, new Date("2026-12-07T07:59:00.000Z"))?.date).toBe("2026-11-30");
    expect(latestDueOccurrence(WEEKLY, new Date("2026-12-07T08:00:00.000Z"))?.date).toBe("2026-12-07");
    expect(latestDueOccurrence(WEEKLY, new Date("2026-12-10T09:00:00.000Z"))?.date).toBe("2026-12-07");
  });
});

describe("rattrapage après une panne", () => {
  const now = new Date("2026-12-10T09:00:00.000Z");

  it("rattrape une fois la dernière échéance manquée, et abandonne les plus anciennes", () => {
    const plan = planCatchUp({ schedule: WEEKLY, now, isDone: () => false, lastDoneDate: "2026-11-16" });
    expect(plan.run?.date).toBe("2026-12-07");
    expect(plan.skipped).toEqual(["2026-11-23", "2026-11-30"]);
  });

  it("ne rattrape rien si la période a déjà son rapport", () => {
    const done = new Set([occurrenceOn(WEEKLY, "2026-12-07").key]);
    expect(planCatchUp({ schedule: WEEKLY, now, isDone: (k) => done.has(k) }).run).toBeNull();
  });

  it("ne rattrape rien pour un rapport arrêté", () => {
    expect(planCatchUp({ schedule: { ...WEEKLY, status: "stopped" }, now, isDone: () => false }).run).toBeNull();
  });
});

describe("délégation et accès (SEC-14)", () => {
  const check = (lookup: DelegationLookup | null, boardAccess: BoardAccess = "ok", schedule = WEEKLY) =>
    checkPreconditions({ schedule, lookup, boardAccess });
  /** Contexte forgé à la main : `createUserContext` refuse déjà une délégation d'un autre agent. */
  const forged = (patch: Partial<UserContext>): DelegationLookup => ({ status: "active", ctx: { ...scheduledContext(), ...patch } });

  it("exécute avec une délégation valide", () => {
    expect(check(active())).toEqual({ ok: true });
  });

  it.each([
    ["sans délégation", null, "ok", "delegation_missing"],
    ["délégation introuvable", { status: "missing" }, "ok", "delegation_missing"],
    ["délégation révoquée", { status: "revoked" }, "ok", "delegation_revoked"],
    ["délégation expirée", { status: "expired" }, "ok", "delegation_expired"],
    ["contexte sans délégation", forged({ delegation: null }), "ok", "delegation_missing"],
    ["autre délégation que celle du rapport", active({ ...DELEGATION, id: "dg-2" }), "ok", "delegation_mismatch"],
    ["délégation d'un autre agent", forged({ delegation: { ...DELEGATION, agentId: "maestro" } }), "ok", "delegation_mismatch"],
    ["contexte d'un autre agent", forged({ agentId: "maestro" }), "ok", "delegation_mismatch"],
    ["déclencheur conversationnel", forged({ trigger: "chat" }), "ok", "delegation_mismatch"],
    ["délégation d'un autre utilisateur", forged({ user: { ...scheduledContext().user, id: "2" } }), "ok", "delegation_mismatch"],
    ["board non délégué", active({ ...DELEGATION, boardIds: ["43"] }), "ok", "board_not_delegated"],
    ["collecte non déléguée", active({ ...DELEGATION, tools: ["deposit_report_card", "notify_author"] }), "ok", "tools_not_delegated"],
    [
      "carte sans l'avis à l'auteur (rapport non vérifié)",
      active({ ...DELEGATION, tools: ["collect_activity", "deposit_report_card"], writesWithoutConfirmation: ["deposit_report_card"] }),
      "ok",
      "deposit_not_delegated",
    ],
    ["dépôt soumis à confirmation (défaut)", active({ ...DELEGATION, writesWithoutConfirmation: [] }), "ok", "deposit_not_delegated"],
    ["dépôt sans clic mais hors des outils délégués", active({ ...DELEGATION, tools: ["collect_activity"] }), "ok", "deposit_not_delegated"],
    ["accès au board perdu", active(), "not_found", "board_access_lost"],
    ["session refusée par Orqea", active(), "unauthorized", "delegation_revoked"],
  ] as const)("s'arrête : %s", (_label, lookup, access, reason) => {
    expect(check(lookup as DelegationLookup | null, access)).toEqual({ ok: false, reason, stopSchedule: true });
  });

  it("un rapport arrêté ne s'exécute plus, sans nouvel arrêt", () => {
    expect(check(active(), "ok", { ...WEEKLY, status: "stopped" })).toEqual({
      ok: false,
      reason: "schedule_stopped",
      stopSchedule: false,
    });
  });

  it("un dépôt en notification n'exige que la notification à l'auteur", () => {
    const notify: ScheduledReport = { ...WEEKLY, delivery: { kind: "notification" } };
    const notifying = { ...DELEGATION, tools: ["collect_activity", "notify_author"], writesWithoutConfirmation: ["notify_author"] };
    expect(check(active(notifying), "ok", notify)).toEqual({ ok: true });
    expect(check(active(notifying), "ok", WEEKLY)).toMatchObject({ ok: false, reason: "deposit_not_delegated" });
    const cardOnly = { ...DELEGATION, writesWithoutConfirmation: ["deposit_report_card"] };
    expect(check(active(cardOnly), "ok", notify)).toMatchObject({ ok: false, reason: "deposit_not_delegated" });
  });

  it("relit le board avec le jeton délégué, en lecture seule", async () => {
    const fake = fakeFor();
    expect(await probeBoardAccess(fake.client(), scheduledContext(), "42")).toBe("ok");
    expect(await probeBoardAccess(fake.client(), scheduledContext(), "90")).toBe("not_found");
    expect(await probeBoardAccess(fake.client(), scheduledContext(DELEGATION, REVOKED_TOKEN), "42")).toBe("unauthorized");
    expect(fake.calls.map((c) => `${c.method} ${c.path} ${c.status}`)).toEqual([
      "GET /api/mcp/boards/42/lists 200",
      "GET /api/mcp/boards/90/lists 404",
      "GET /api/mcp/boards/42/lists 401",
    ]);
  });
});

describe("dépôt dans Orqea, jamais ailleurs", () => {
  const period = { from: "2026-11-30", to: "2026-12-06" };
  const key = periodKey(WEEKLY, period);

  it("dépose une carte « Compte rendu » quand le texte est vérifié", () => {
    expect(buildDeposit({ schedule: WEEKLY, period, key, text: "Rapport", verification: VERIFIED })).toEqual({
      kind: "create_card",
      boardId: "42",
      listId: "4",
      title: "Compte rendu « Semaine » du 2026-11-30 au 2026-12-06",
      description: "Rapport",
      idempotencyKey: key,
    });
  });

  it("ne dépose rien dans la carte si le texte n'est pas vérifié : l'auteur est notifié", () => {
    const action = buildDeposit({ schedule: WEEKLY, period, key, text: "Rapport", verification: UNVERIFIED });
    expect(action).toMatchObject({ kind: "notify_author", userId: "1", unverified: true });
    expect(action.kind === "notify_author" && action.body).toContain("Nombre absent des faits collectés : 12");
  });

  it("refuse tout dépôt hors forme, hors board ou vers un autre destinataire", () => {
    const card = buildDeposit({ schedule: WEEKLY, period, key, text: "R", verification: VERIFIED });
    expect(() => assertDepositInsideOrqea(card, WEEKLY)).not.toThrow();
    expect(() => assertDepositInsideOrqea({ ...card, boardId: "90" }, WEEKLY)).toThrow(/autre board/);
    const withEmail = { ...card, email: "client@example.com" } as unknown as DepositAction;
    expect(() => assertDepositInsideOrqea(withEmail, WEEKLY)).toThrow(/champ inattendu email/);
    const toSomeoneElse: DepositAction = {
      kind: "notify_author",
      userId: "2",
      boardId: "42",
      title: "t",
      body: "b",
      idempotencyKey: key,
      unverified: false,
    };
    expect(() => assertDepositInsideOrqea(toSomeoneElse, WEEKLY)).toThrow(/qu'à l'auteur/);
    const smuggled = { kind: "send_email", to: "x@example.com" } as unknown as DepositAction;
    expect(() => assertDepositInsideOrqea(smuggled, WEEKLY)).toThrow(/forme inconnue/);
  });
});

// ── Orchestrateur ────────────────────────────────────────────────────────────────────────

function memoryStore(): ScheduleStore & { state: Map<string, "claimed" | "done">; ttls: number[] } {
  const state = new Map<string, "claimed" | "done">();
  const ttls: number[] = [];
  return {
    state,
    ttls,
    async claim(key, ttlMs) {
      ttls.push(ttlMs);
      if (state.has(key)) return false; // vérifier-et-poser sans attente : atomique comme SET NX
      state.set(key, "claimed");
      return true;
    },
    async complete(key) {
      state.set(key, "done");
    },
    async release(key) {
      state.delete(key);
    },
  };
}

function deps(overrides: Partial<ScheduledRunDeps> = {}) {
  const deposits: DepositAction[] = [];
  const stops: string[] = [];
  const contexts: UserContext[] = [];
  let generations = 0;
  let probes = 0;
  const store = memoryStore();
  const base: ScheduledRunDeps = {
    store,
    loadDelegation: async () => active(),
    checkBoardAccess: async () => {
      probes += 1;
      return "ok";
    },
    generate: async ({ ctx }) => {
      contexts.push(ctx);
      generations += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { text: "Compte rendu vérifié", verification: VERIFIED };
    },
    deposit: async (action) => {
      deposits.push(action);
    },
    stopSchedule: async (id, reason) => {
      stops.push(`${id}:${reason}`);
    },
    ...overrides,
  };
  return { deps: base, deposits, stops, store, contexts, generations: () => generations, probes: () => probes };
}

describe("exécution d'un rapport programmé", () => {
  it("rédige et dépose une fois, puis marque la période faite", async () => {
    const t = deps();
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome.status).toBe("deposited");
    expect(t.deposits).toHaveLength(1);
    expect(t.store.state.get(outcome.key)).toBe("done");
    expect(t.store.ttls).toEqual([CLAIM_TTL_MS]);
    // La rédaction tourne sous le contexte délégué que la passerelle a construit.
    expect(t.contexts).toHaveLength(1);
    expect(t.contexts[0]).toMatchObject({ agentId: "echo", trigger: "schedule", delegation: DELEGATION, user: { id: ALICE.id } });
  });

  it("deux déclenchements simultanés de la même période ne produisent qu'un rapport", async () => {
    const t = deps();
    const outcomes = await Promise.all([
      runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" }),
      runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" }),
    ]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(["deposited", "duplicate"]);
    expect(t.deposits).toHaveLength(1);
    expect(t.generations()).toBe(1);
  });

  it("un rattrapage après un déclenchement réussi ne produit rien de plus", async () => {
    const t = deps();
    await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    const plan = planCatchUp({
      schedule: WEEKLY,
      now: new Date("2026-12-10T09:00:00.000Z"),
      isDone: (k) => t.store.state.get(k) === "done",
    });
    expect(plan.run).toBeNull();
    const again = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(again.status).toBe("duplicate");
    expect(t.deposits).toHaveLength(1);
  });

  it("libère la période après un échec, pour un nouvel essai unique", async () => {
    let fail = true;
    const t = deps({
      deposit: async () => {
        if (fail) throw new Error("Orqea indisponible");
      },
    });
    const first = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(first).toMatchObject({ status: "failed", error: "Orqea indisponible" });
    expect(t.store.state.has(first.key)).toBe(false);
    fail = false;
    const retry = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(retry.status).toBe("deposited");
  });

  it("s'arrête de lui-même si l'auteur a perdu l'accès au board, sans rien rédiger", async () => {
    const t = deps({ checkBoardAccess: async () => "not_found" });
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome).toMatchObject({ status: "stopped", reason: "board_access_lost" });
    expect(t.stops).toEqual(["sr-1:board_access_lost"]);
    expect(t.generations()).toBe(0);
    expect(t.deposits).toHaveLength(0);
  });

  it("s'arrête de lui-même si l'auteur a révoqué la délégation, sans relire le board", async () => {
    const t = deps({ loadDelegation: async () => ({ status: "revoked" }) });
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome).toMatchObject({ status: "stopped", reason: "delegation_revoked" });
    expect(t.stops).toEqual(["sr-1:delegation_revoked"]);
    expect(t.probes()).toBe(0);
    expect(t.generations()).toBe(0);
  });

  it("ne relit pas un board que la délégation ne couvre pas", async () => {
    const t = deps({ loadDelegation: async () => active({ ...DELEGATION, boardIds: ["43"] }) });
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome).toMatchObject({ status: "stopped", reason: "board_not_delegated" });
    expect(t.probes()).toBe(0);
  });

  it("s'arrête si Orqea refuse la session déléguée en relisant le board", async () => {
    const t = deps({ checkBoardAccess: async () => "unauthorized" });
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome).toMatchObject({ status: "stopped", reason: "delegation_revoked" });
    expect(t.generations()).toBe(0);
  });

  it("retient un rapport non vérifié et le signale à son auteur", async () => {
    const t = deps({ generate: async () => ({ text: "Texte douteux", verification: UNVERIFIED }) });
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome.status).toBe("withheld");
    expect(t.deposits[0]).toMatchObject({ kind: "notify_author", userId: "1", unverified: true });
  });
});
