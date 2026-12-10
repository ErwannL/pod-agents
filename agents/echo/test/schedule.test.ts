import { describe, expect, it } from "vitest";
import type { Delegation } from "../src/socle.js";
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
  reportPeriod,
  runScheduledReport,
  validateSchedule,
  type DepositAction,
  type ScheduleStore,
  type ScheduledReport,
  type ScheduledRunDeps,
} from "../src/schedule.js";
import type { VerificationResult } from "../src/verifier/index.js";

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

const DELEGATION: Delegation = {
  id: "dg-1",
  agentId: "echo",
  ownerUserId: "1",
  boardIds: ["42"],
  tools: ["collect_activity"],
  writesWithoutConfirmation: ["deposit_report_card"],
  createdAt: "2026-11-01T00:00:00.000Z",
  revokedAt: null,
  expiresAt: null,
};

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
  const now = new Date("2026-12-07T08:00:00.000Z");
  const check = (delegation: Delegation | null, boardAccess: "ok" | "not_found" = "ok", schedule = WEEKLY) =>
    checkPreconditions({ schedule, delegation, boardAccess, now });

  it("exécute avec une délégation valide", () => {
    expect(check(DELEGATION)).toEqual({ ok: true });
  });

  it.each([
    ["sans délégation", null, "ok", "delegation_missing"],
    ["délégation révoquée", { ...DELEGATION, revokedAt: "2026-12-01T00:00:00.000Z" }, "ok", "delegation_revoked"],
    ["délégation expirée", { ...DELEGATION, expiresAt: "2026-12-07T07:00:00.000Z" }, "ok", "delegation_expired"],
    ["délégation d'un autre agent", { ...DELEGATION, agentId: "maestro" }, "ok", "delegation_mismatch"],
    ["délégation d'un autre utilisateur", { ...DELEGATION, ownerUserId: "2" }, "ok", "delegation_mismatch"],
    ["board non délégué", { ...DELEGATION, boardIds: ["43"] }, "ok", "board_not_delegated"],
    ["collecte non déléguée", { ...DELEGATION, tools: [] }, "ok", "tools_not_delegated"],
    ["dépôt soumis à confirmation (défaut)", { ...DELEGATION, writesWithoutConfirmation: [] }, "ok", "deposit_not_delegated"],
    ["accès au board perdu", DELEGATION, "not_found", "board_access_lost"],
  ] as const)("s'arrête : %s", (_label, delegation, access, reason) => {
    expect(check(delegation, access)).toEqual({ ok: false, reason, stopSchedule: true });
  });

  it("un dépôt en notification exige sa propre écriture déléguée", () => {
    const notify: ScheduledReport = { ...WEEKLY, delivery: { kind: "notification" } };
    expect(check(DELEGATION, "ok", notify)).toMatchObject({ ok: false, reason: "deposit_not_delegated" });
    expect(check({ ...DELEGATION, writesWithoutConfirmation: ["notify_author"] }, "ok", notify)).toEqual({ ok: true });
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
  let generations = 0;
  const store = memoryStore();
  const base: ScheduledRunDeps = {
    store,
    now: () => new Date("2026-12-07T08:00:00.000Z"),
    loadDelegation: async () => DELEGATION,
    checkBoardAccess: async () => "ok",
    generate: async () => {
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
  return { deps: base, deposits, stops, store, generations: () => generations };
}

describe("exécution d'un rapport programmé", () => {
  it("rédige et dépose une fois, puis marque la période faite", async () => {
    const t = deps();
    const outcome = await runScheduledReport(t.deps, { schedule: WEEKLY, occurrenceDate: "2026-12-07" });
    expect(outcome.status).toBe("deposited");
    expect(t.deposits).toHaveLength(1);
    expect(t.store.state.get(outcome.key)).toBe("done");
    expect(t.store.ttls).toEqual([CLAIM_TTL_MS]);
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

  it("s'arrête de lui-même si l'auteur a révoqué la délégation", async () => {
    const t = deps({ loadDelegation: async () => ({ ...DELEGATION, revokedAt: "2026-12-06T10:00:00.000Z" }) });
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
