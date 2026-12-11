/**
 * Écho V3 — rapport programmé (jour, semaine, sprint).
 *
 * Ce module contient la logique propre à Écho, en fonctions pures, et un orchestrateur dont
 * toutes les dépendances sont injectées. Le déclencheur lui-même (horloge, file, appel
 * `POST /agents/echo/runs` par Orqea, verrou Redis) appartient à la passerelle du socle, dont
 * l'exécuteur différé (`DeferredRunner`) n'est encore qu'une interface. Les pièces qu'il branchera
 * (rédaction par `runEcho`, dépôt par les outils `delegated` du registre) sont dans `deferred.ts`.
 *
 * Délégation (SEC-14) : c'est la passerelle qui obtient d'Orqea la délégation et son jeton, puis
 * construit le `UserContext` (déclencheur `schedule`, `ctx.delegation`). Orqea frappe et révoque
 * la délégation, jamais le Pod : une délégation révoquée ou expirée arrive ici comme un refus
 * (`DelegationLookup`), ou comme une session refusée par Orqea en cours de route.
 *
 * Règles :
 * - pas de rapport sans délégation valide : agent `echo`, auteur du rapport, board, outils, et
 *   les écritures de dépôt autorisées sans confirmation (`writesWithoutConfirmation` et `tools`) :
 *   `notify_author` toujours (un rapport non vérifié est signalé à son auteur), plus
 *   `deposit_report_card` pour un dépôt en carte ;
 * - une clé d'unicité par période : deux déclenchements de la même période → un seul rapport ;
 * - après une panne, seule la dernière échéance manquée est rattrapée, une fois ;
 * - le rapport est déposé dans Orqea (carte ou notification), jamais envoyé ailleurs ;
 * - si l'auteur perd l'accès au board ou révoque la délégation, le rapport s'arrête de lui-même.
 */

import { OrqeaError, type Delegation, type OrqeaClient, type UserContext } from "@pod/core";
import { addDays, dayNumber, isIsoDate, isoWeekday, isValidTimeZone, todayIn, zonedTimeToUtc, type IsoDate, type Period } from "./dates.ts";
import { REPORT_TEMPLATES, type TemplateId } from "./templates.ts";
import type { VerificationResult } from "./verifier/index.ts";
import { buildWarning } from "./verification.ts";

export type ScheduledTemplateId = Exclude<TemplateId, "card_summary">;

export type Cadence =
  | { readonly kind: "daily"; readonly weekdaysOnly: boolean }
  | { readonly kind: "weekly"; /** 1 = lundi … 7 = dimanche */ readonly weekday: number }
  | { readonly kind: "sprint"; readonly lengthDays: number; /** premier jour d'un sprint */ readonly anchor: IsoDate };

export type Delivery = { readonly kind: "card"; readonly listId: string } | { readonly kind: "notification" };

export interface ScheduledReport {
  readonly id: string;
  readonly boardId: string;
  readonly authorUserId: string;
  readonly delegationId: string;
  readonly template: ScheduledTemplateId;
  readonly cadence: Cadence;
  readonly hour: number;
  readonly minute: number;
  readonly timezone: string;
  readonly delivery: Delivery;
  readonly status: "active" | "stopped";
}

/**
 * Outil de niveau `delegated` de chaque forme de dépôt (`packages/tools/src/deposit_report.ts`) ; le
 * socle les exige dans `writesWithoutConfirmation` et dans `tools` de la délégation.
 */
export const DEPOSIT_WRITES = { card: "deposit_report_card", notification: "notify_author" } as const;
/** Outils qu'un rapport programmé utilise ; la délégation doit les couvrir. */
export const SCHEDULED_TOOLS = ["collect_activity"] as const;
/** Durée de réservation d'une clé : au-delà, une exécution interrompue peut être rattrapée. */
export const CLAIM_TTL_MS = 30 * 60_000;
const MAX_LOOKBACK_DAYS = 400;
const MAX_PERIOD_DAYS = 92;

// ── Validation ───────────────────────────────────────────────────────────────────────────

export function validateSchedule(schedule: ScheduledReport): string[] {
  const errors: string[] = [];
  const id = /^[1-9][0-9]{0,19}$/;
  if (!id.test(schedule.boardId)) errors.push("Board invalide.");
  if (schedule.id.trim() === "") errors.push("Identifiant de rapport vide.");
  if (!(schedule.template in REPORT_TEMPLATES) || (schedule.template as string) === "card_summary") {
    errors.push("Modèle de rapport non programmable.");
  }
  if (!Number.isInteger(schedule.hour) || schedule.hour < 0 || schedule.hour > 23) errors.push("Heure invalide.");
  if (!Number.isInteger(schedule.minute) || schedule.minute < 0 || schedule.minute > 59) errors.push("Minute invalide.");
  if (!isValidTimeZone(schedule.timezone)) errors.push("Fuseau invalide.");
  if (schedule.delivery.kind === "card" && !id.test(schedule.delivery.listId)) errors.push("Liste de dépôt invalide.");
  const { cadence } = schedule;
  if (cadence.kind === "weekly" && !(Number.isInteger(cadence.weekday) && cadence.weekday >= 1 && cadence.weekday <= 7)) {
    errors.push("Jour de la semaine invalide.");
  }
  if (cadence.kind === "sprint") {
    if (!Number.isInteger(cadence.lengthDays) || cadence.lengthDays < 1 || cadence.lengthDays > MAX_PERIOD_DAYS) {
      errors.push(`Un sprint dure de 1 à ${MAX_PERIOD_DAYS} jours.`);
    }
    if (!isIsoDate(cadence.anchor)) errors.push("Début de sprint invalide.");
  }
  return errors;
}

// ── Échéances et périodes ────────────────────────────────────────────────────────────────

/** Le rapport tombe-t-il ce jour-là (date locale du fuseau du rapport) ? */
export function isOccurrenceDay(schedule: ScheduledReport, date: IsoDate): boolean {
  const { cadence } = schedule;
  switch (cadence.kind) {
    case "daily":
      return !cadence.weekdaysOnly || isoWeekday(date) <= 5;
    case "weekly":
      return isoWeekday(date) === cadence.weekday;
    case "sprint": {
      const offset = dayNumber(date) - dayNumber(cadence.anchor);
      // La première échéance clôt le premier sprint : anchor + longueur.
      return offset >= cadence.lengthDays && offset % cadence.lengthDays === 0;
    }
  }
}

/** Instant UTC de l'échéance d'un jour donné. */
export function occurrenceInstant(schedule: ScheduledReport, date: IsoDate): Date {
  return zonedTimeToUtc(date, schedule.hour, schedule.minute, schedule.timezone);
}

/** Période couverte par l'échéance d'un jour : de l'échéance précédente à la veille, incluses. */
export function reportPeriod(schedule: ScheduledReport, date: IsoDate): Period {
  const { cadence } = schedule;
  const to = addDays(date, -1);
  switch (cadence.kind) {
    case "weekly":
      return { from: addDays(date, -7), to };
    case "sprint":
      return { from: addDays(date, -cadence.lengthDays), to };
    case "daily": {
      let from = to;
      while (cadence.weekdaysOnly && isoWeekday(from) > 5) from = addDays(from, -1);
      return { from, to };
    }
  }
}

/** Clé d'unicité : un rapport par programmation et par période, quel que soit le déclencheur. */
export function periodKey(schedule: ScheduledReport, period: Period): string {
  return `echo:scheduled-report:${schedule.id}:${period.from}:${period.to}`;
}

export interface Occurrence {
  readonly date: IsoDate;
  readonly at: Date;
  readonly period: Period;
  readonly key: string;
}

export function occurrenceOn(schedule: ScheduledReport, date: IsoDate): Occurrence {
  const period = reportPeriod(schedule, date);
  return { date, at: occurrenceInstant(schedule, date), period, key: periodKey(schedule, period) };
}

/** Dernière échéance déjà passée à l'instant `now`, ou null. */
export function latestDueOccurrence(schedule: ScheduledReport, now: Date): Occurrence | null {
  const today = todayIn(schedule.timezone, now);
  for (let back = 0; back <= MAX_LOOKBACK_DAYS; back += 1) {
    const date = addDays(today, -back);
    if (isOccurrenceDay(schedule, date) && occurrenceInstant(schedule, date).getTime() <= now.getTime()) {
      return occurrenceOn(schedule, date);
    }
  }
  return null;
}

export interface CatchUpPlan {
  /** L'échéance à rattraper, une fois, ou null. */
  readonly run: Occurrence | null;
  /** Échéances plus anciennes manquées, abandonnées (à journaliser). */
  readonly skipped: readonly IsoDate[];
}

/**
 * Au redémarrage (ou au passage du balayeur), décide du rattrapage : seule la dernière
 * échéance passée est rattrapée, si sa clé n'est pas déjà faite ; les plus anciennes sont
 * abandonnées. La clé d'unicité garantit qu'un rattrapage et un déclenchement normal de la
 * même période ne produisent qu'un rapport.
 */
export function planCatchUp(input: {
  readonly schedule: ScheduledReport;
  readonly now: Date;
  readonly isDone: (key: string) => boolean;
  /** Date de la dernière échéance faite, pour compter les échéances abandonnées. */
  readonly lastDoneDate?: IsoDate;
}): CatchUpPlan {
  const { schedule, now, isDone, lastDoneDate } = input;
  if (schedule.status !== "active") return { run: null, skipped: [] };
  const latest = latestDueOccurrence(schedule, now);
  if (!latest) return { run: null, skipped: [] };
  const skipped: IsoDate[] = [];
  if (lastDoneDate !== undefined && isIsoDate(lastDoneDate)) {
    for (let date = addDays(latest.date, -1); date > lastDoneDate && skipped.length < MAX_LOOKBACK_DAYS; date = addDays(date, -1)) {
      if (isOccurrenceDay(schedule, date)) skipped.unshift(date);
    }
  }
  return { run: isDone(latest.key) ? null : latest, skipped };
}

// ── Délégation et accès ──────────────────────────────────────────────────────────────────

export type StopReason =
  | "schedule_stopped"
  | "delegation_missing"
  | "delegation_revoked"
  | "delegation_expired"
  | "delegation_mismatch"
  | "board_not_delegated"
  | "tools_not_delegated"
  | "deposit_not_delegated"
  | "board_access_lost";

export type Preconditions = { readonly ok: true } | { readonly ok: false; readonly reason: StopReason; readonly stopSchedule: boolean };

/**
 * Délégation telle que la passerelle l'obtient d'Orqea (SEC-14). Active : le contexte que la
 * passerelle a construit avec le jeton de la délégation (`ctx.delegation`, déclencheur `schedule`).
 */
export type DelegationLookup =
  | { readonly status: "active"; readonly ctx: UserContext }
  | { readonly status: "missing" | "revoked" | "expired" };

/** Accès au board de l'auteur, lu avec le jeton de la délégation. */
export type BoardAccess = "ok" | "not_found" | "unauthorized";

/** Message affiché à l'auteur quand son rapport programmé s'arrête. */
export const STOP_MESSAGES: Readonly<Record<StopReason, string>> = {
  schedule_stopped: "Ce rapport programmé est arrêté.",
  delegation_missing: "Ce rapport programmé n'a plus de délégation : il est arrêté.",
  delegation_revoked: "Vous avez révoqué la délégation d'Écho : ce rapport programmé est arrêté.",
  delegation_expired: "La délégation d'Écho a expiré : ce rapport programmé est arrêté.",
  delegation_mismatch: "La délégation ne correspond pas à ce rapport : il est arrêté.",
  board_not_delegated: "La délégation ne couvre plus ce board : ce rapport programmé est arrêté.",
  tools_not_delegated: "La délégation ne couvre plus la collecte d'activité : ce rapport programmé est arrêté.",
  deposit_not_delegated: "La délégation n'autorise plus le dépôt du rapport ou l'avis à son auteur : ce rapport programmé est arrêté.",
  board_access_lost: "Vous n'avez plus accès à ce board : ce rapport programmé est arrêté.",
};

/** Écriture du dépôt nominal (carte ou notification). */
export function requiredDepositWrite(schedule: ScheduledReport): string {
  return DEPOSIT_WRITES[schedule.delivery.kind];
}

/**
 * Écritures que la délégation doit autoriser sans confirmation : celle du dépôt nominal, et toujours
 * la notification à l'auteur, par laquelle un rapport non vérifié lui est signalé (`buildDeposit`).
 */
export function requiredDepositWrites(schedule: ScheduledReport): readonly string[] {
  return [...new Set([requiredDepositWrite(schedule), DEPOSIT_WRITES.notification])];
}

/** La délégation active d'un contexte, ou null. */
export function delegationOf(lookup: DelegationLookup | null): Delegation | null {
  return lookup?.status === "active" ? lookup.ctx.delegation : null;
}

/** Conditions d'une exécution sans l'utilisateur (SEC-14). Toute absence arrête le rapport. */
export function checkPreconditions(input: {
  readonly schedule: ScheduledReport;
  readonly lookup: DelegationLookup | null;
  readonly boardAccess: BoardAccess;
}): Preconditions {
  const { schedule, lookup, boardAccess } = input;
  const stop = (reason: StopReason): Preconditions => ({ ok: false, reason, stopSchedule: true });
  if (schedule.status !== "active") return { ok: false, reason: "schedule_stopped", stopSchedule: false };
  if (!lookup) return stop("delegation_missing");
  if (lookup.status !== "active") {
    return stop(lookup.status === "revoked" ? "delegation_revoked" : lookup.status === "expired" ? "delegation_expired" : "delegation_missing");
  }
  const { ctx } = lookup;
  const delegation = ctx.delegation;
  if (!delegation) return stop("delegation_missing");
  if (
    delegation.id !== schedule.delegationId ||
    delegation.agentId !== "echo" ||
    ctx.agentId !== "echo" ||
    ctx.trigger !== "schedule" ||
    ctx.user.id !== schedule.authorUserId
  ) {
    return stop("delegation_mismatch");
  }
  if (!delegation.boardIds.includes(schedule.boardId)) return stop("board_not_delegated");
  if (!SCHEDULED_TOOLS.every((tool) => delegation.tools.includes(tool))) return stop("tools_not_delegated");
  // Écritures sans clic (niveau `delegated` du socle) : dans `writesWithoutConfirmation` ET dans `tools`.
  for (const deposit of requiredDepositWrites(schedule)) {
    if (!delegation.writesWithoutConfirmation.includes(deposit) || !delegation.tools.includes(deposit)) {
      return stop("deposit_not_delegated");
    }
  }
  // Une session refusée par Orqea en lisant le board : la délégation a été révoquée.
  if (boardAccess === "unauthorized") return stop("delegation_revoked");
  if (boardAccess !== "ok") return stop("board_access_lost");
  return { ok: true };
}

/**
 * Le board du rapport est-il encore lisible par l'auteur, avec le jeton de la délégation ?
 * Lecture GET du catalogue (`listLists`), comme un outil : 404 = accès perdu, 401 = révoquée.
 * Une indisponibilité d'Orqea est levée : l'exécution échoue et pourra être rejouée.
 */
export async function probeBoardAccess(orqea: OrqeaClient, ctx: UserContext, boardId: string, signal?: AbortSignal): Promise<BoardAccess> {
  try {
    await orqea.reader(ctx, signal).get("listLists", { boardId });
    return "ok";
  } catch (err) {
    if (err instanceof OrqeaError && err.code === "not_found") return "not_found";
    if (err instanceof OrqeaError && err.isAuthFailure) return "unauthorized";
    throw err;
  }
}

// ── Dépôt ────────────────────────────────────────────────────────────────────────────────

/** Les deux seules formes de dépôt : dans Orqea, jamais vers une adresse ou un service tiers. */
export type DepositAction =
  | {
      readonly kind: "create_card";
      readonly boardId: string;
      readonly listId: string;
      readonly title: string;
      readonly description: string;
      /** Transmise à Orqea pour qu'un dépôt rejoué ne crée pas deux cartes. */
      readonly idempotencyKey: string;
    }
  | {
      readonly kind: "notify_author";
      readonly userId: string;
      readonly boardId: string;
      readonly title: string;
      readonly body: string;
      readonly idempotencyKey: string;
      /** Vrai si le rapport n'a pas passé la vérification : à relire, rien n'a été déposé. */
      readonly unverified: boolean;
    };

export function reportTitle(schedule: ScheduledReport, period: Period): string {
  const label = REPORT_TEMPLATES[schedule.template].label;
  return period.from === period.to
    ? `Compte rendu « ${label} » du ${period.from}`
    : `Compte rendu « ${label} » du ${period.from} au ${period.to}`;
}

export function buildDeposit(input: {
  readonly schedule: ScheduledReport;
  readonly period: Period;
  readonly key: string;
  readonly text: string;
  readonly verification: VerificationResult;
}): DepositAction {
  const { schedule, period, key, text, verification } = input;
  const title = reportTitle(schedule, period);
  if (!verification.ok) {
    return {
      kind: "notify_author",
      userId: schedule.authorUserId,
      boardId: schedule.boardId,
      title: `${title} — non vérifié`,
      body: `${buildWarning(verification.issues)}\n\n---\n\n${text}`,
      idempotencyKey: key,
      unverified: true,
    };
  }
  if (schedule.delivery.kind === "card") {
    return {
      kind: "create_card",
      boardId: schedule.boardId,
      listId: schedule.delivery.listId,
      title,
      description: text,
      idempotencyKey: key,
    };
  }
  return {
    kind: "notify_author",
    userId: schedule.authorUserId,
    boardId: schedule.boardId,
    title,
    body: text,
    idempotencyKey: key,
    unverified: false,
  };
}

/** Garde à l'exécution : un dépôt ne sort jamais d'Orqea et reste sur le board du rapport. */
export function assertDepositInsideOrqea(action: DepositAction, schedule: ScheduledReport): void {
  const allowedKeys: Record<DepositAction["kind"], readonly string[]> = {
    create_card: ["kind", "boardId", "listId", "title", "description", "idempotencyKey"],
    notify_author: ["kind", "userId", "boardId", "title", "body", "idempotencyKey", "unverified"],
  };
  const keys = allowedKeys[action.kind];
  if (!keys) throw new Error("Dépôt refusé : forme inconnue.");
  for (const key of Object.keys(action)) {
    if (!keys.includes(key)) throw new Error(`Dépôt refusé : champ inattendu ${key}.`);
  }
  if (action.boardId !== schedule.boardId) throw new Error("Dépôt refusé : autre board que celui du rapport.");
  if (action.kind === "notify_author" && action.userId !== schedule.authorUserId) {
    throw new Error("Dépôt refusé : une notification ne va qu'à l'auteur du rapport.");
  }
}

// ── Orchestration ────────────────────────────────────────────────────────────────────────

/** Réservation des clés d'unicité (Redis `SET NX PX` dans le socle). */
export interface ScheduleStore {
  /** Réserve la clé de façon atomique ; false si elle est déjà réservée ou faite. */
  claim(key: string, ttlMs: number): Promise<boolean>;
  /** Marque la clé faite, sans expiration. */
  complete(key: string): Promise<void>;
  /** Libère une réservation après un échec, pour permettre un nouvel essai. */
  release(key: string): Promise<void>;
}

export interface ScheduledRunDeps {
  readonly store: ScheduleStore;
  /** Délégation et contexte, obtenus d'Orqea par la passerelle (jamais frappés par le Pod). */
  loadDelegation(delegationId: string): Promise<DelegationLookup>;
  /** Le board est-il encore lisible par l'auteur ? (`probeBoardAccess`, avec le contexte délégué). */
  checkBoardAccess(schedule: ScheduledReport, ctx: UserContext): Promise<BoardAccess>;
  /** Rédaction : `runEcho` (déclencheur `schedule`), vérification et réécriture comprises (`deferred.ts`). */
  generate(input: {
    readonly schedule: ScheduledReport;
    readonly period: Period;
    readonly ctx: UserContext;
  }): Promise<{ readonly text: string; readonly verification: VerificationResult }>;
  /** Dépôt par les outils `delegated` du registre, sous le contexte délégué (`deferred.ts`). */
  deposit(action: DepositAction, ctx: UserContext): Promise<void>;
  stopSchedule(scheduleId: string, reason: StopReason, message: string): Promise<void>;
}

export type ScheduledRunOutcome =
  | { readonly status: "duplicate"; readonly key: string }
  | { readonly status: "stopped"; readonly key: string; readonly reason: StopReason }
  | { readonly status: "deposited"; readonly key: string; readonly action: DepositAction }
  | { readonly status: "withheld"; readonly key: string; readonly action: DepositAction }
  | { readonly status: "failed"; readonly key: string; readonly error: string };

export async function runScheduledReport(
  deps: ScheduledRunDeps,
  input: { readonly schedule: ScheduledReport; readonly occurrenceDate: IsoDate },
): Promise<ScheduledRunOutcome> {
  const { schedule, occurrenceDate } = input;
  const { period, key } = occurrenceOn(schedule, occurrenceDate);

  if (!(await deps.store.claim(key, CLAIM_TTL_MS))) return { status: "duplicate", key };

  try {
    const lookup = await deps.loadDelegation(schedule.delegationId);
    // La délégation d'abord : le board n'est relu que s'il est délégué, avec le jeton délégué.
    const delegated = checkPreconditions({ schedule, lookup, boardAccess: "ok" });
    const pre =
      delegated.ok && lookup.status === "active"
        ? checkPreconditions({ schedule, lookup, boardAccess: await deps.checkBoardAccess(schedule, lookup.ctx) })
        : delegated;
    if (!pre.ok) {
      if (pre.stopSchedule) await deps.stopSchedule(schedule.id, pre.reason, STOP_MESSAGES[pre.reason]);
      await deps.store.complete(key);
      return { status: "stopped", key, reason: pre.reason };
    }
    if (lookup.status !== "active") throw new Error("Délégation inactive."); // déjà refusée par checkPreconditions

    const { text, verification } = await deps.generate({ schedule, period, ctx: lookup.ctx });
    const action = buildDeposit({ schedule, period, key, text, verification });
    assertDepositInsideOrqea(action, schedule);
    await deps.deposit(action, lookup.ctx);
    await deps.store.complete(key);
    return verification.ok ? { status: "deposited", key, action } : { status: "withheld", key, action };
  } catch (error) {
    await deps.store.release(key);
    return { status: "failed", key, error: error instanceof Error ? error.message : String(error) };
  }
}
