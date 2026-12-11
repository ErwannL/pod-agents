/**
 * Écho V3 branché — le traitement d'un déclenchement `schedule` (`runDeferred` de l'agent).
 *
 * Orqea planifie : à chaque échéance, il appelle `POST /agents/echo/runs` (`trigger: "schedule"`,
 * `delegationId`, `idempotencyKey`). L'exécuteur différé de la passerelle (`GatewayDeferredRunner`)
 * échange la délégation contre un jeton délégué, construit le `UserContext` (déclencheur `schedule`),
 * vérifie le board, l'interrupteur, et appelle ce traitement avec ses plafonds (temps, jetons, quota
 * IA consommé au premier tour du modèle). Ici :
 *
 * 1. le rapport programmé est lu dans la délégation (`ctx.delegation.options`, clés `echo.*`
 *    saisies à l'écran de délégation d'Orqea) : réglage invalide = rapport arrêté ;
 * 2. rattrapage (cahier d'Écho) : seule la DERNIÈRE échéance passée est faite, une fois — sa clé de
 *    période (`input.store`, partagée entre instances) dit si elle l'est déjà. Les plus anciennes
 *    sont abandonnées ;
 * 3. `runScheduledReport` (`schedule.ts`) : préconditions de la délégation, rédaction par `runEcho`
 *    avec la collecte seule (le modèle ne voit ni proposition ni dépôt), vérification et au plus une
 *    réécriture AVANT tout dépôt (rien n'est diffusé en différé), puis dépôt par les outils
 *    `delegated` du registre. Un rapport non vérifié n'est pas déposé dans la carte : son auteur est
 *    notifié (`notify_author`, `unverified: true`).
 *
 * Arrêts : une précondition perdue (délégation, board, outils) rend `stopped` ; l'exécuteur le signale
 * à Orqea (`stopDelegation`), qui arrête la programmation et prévient l'auteur (messages de
 * référence : `STOP_MESSAGES`). Un jeton délégué refusé en cours de route arrête aussi l'exécution
 * (exécuteur). Un échec libère la période : le déclenchement suivant d'Orqea la rattrape.
 */

import { OrqeaError, type DeferredRunInput, type DeferredRunOutcome, type OrqeaReader, type UserContext } from "@pod/core";
import { isIsoDate } from "./dates.ts";
import { depositThroughTools, generateScheduledReport } from "./deferred.ts";
import {
  latestDueOccurrence,
  runScheduledReport,
  validateSchedule,
  type BoardAccess,
  type Cadence,
  type Delivery,
  type ScheduledReport,
  type ScheduledTemplateId,
} from "./schedule.ts";
import { TEMPLATE_IDS } from "./templates.ts";
import { ECHO_DEPOSIT_TOOLS, ECHO_SCHEDULED_TOOLS } from "./tools.ts";

/** Préfixe des réglages d'Écho dans `Delegation.options`. */
export const ECHO_OPTION_PREFIX = "echo.";

/**
 * Réglages d'un rapport programmé, tels qu'Orqea les met dans la délégation (`options`) :
 *
 * | Clé | Valeur |
 * | --- | --- |
 * | `echo.schedule_id` | identifiant du rapport programmé dans Orqea, `[A-Za-z0-9_-]{1,64}` |
 * | `echo.board_id` | board du rapport (défaut : le seul board de la délégation) |
 * | `echo.template` | `week`, `standup`, `client_update` ou `release_notes` |
 * | `echo.cadence` | `daily`, `weekdays`, `weekly` ou `sprint` |
 * | `echo.weekday` | 1 (lundi) à 7, pour `weekly` (défaut 1) |
 * | `echo.sprint_days`, `echo.sprint_anchor` | durée (1 à 92 jours) et premier jour d'un sprint (`AAAA-MM-JJ`) |
 * | `echo.hour`, `echo.minute` | heure locale de l'échéance (minute : défaut 0) |
 * | `echo.timezone` | fuseau IANA (défaut : celui de l'auteur) |
 * | `echo.delivery` | `card` (carte « Compte rendu ») ou `notification` |
 * | `echo.list_id` | liste de la carte (défaut : la liste de la délégation) |
 */
export const ECHO_SCHEDULE_OPTIONS = [
  "schedule_id",
  "board_id",
  "template",
  "cadence",
  "weekday",
  "sprint_days",
  "sprint_anchor",
  "hour",
  "minute",
  "timezone",
  "delivery",
  "list_id",
] as const;

const SCHEDULE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SCHEDULED_TEMPLATES = TEMPLATE_IDS.filter((t): t is ScheduledTemplateId => t !== "card_summary");

export type ScheduleFromDelegation = { readonly ok: true; readonly schedule: ScheduledReport } | { readonly ok: false; readonly errors: readonly string[] };

/** Rapport programmé décrit par la délégation du contexte (auteur = porteur du jeton délégué). */
export function scheduleFromDelegation(ctx: UserContext): ScheduleFromDelegation {
  const delegation = ctx.delegation;
  if (!delegation) return { ok: false, errors: ["Aucune délégation."] };
  const options = delegation.options ?? {};
  const errors: string[] = [];
  const raw = (name: (typeof ECHO_SCHEDULE_OPTIONS)[number]) => options[`${ECHO_OPTION_PREFIX}${name}`];
  const text = (name: (typeof ECHO_SCHEDULE_OPTIONS)[number]): string | undefined => {
    const v = raw(name);
    return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : undefined;
  };
  const int = (name: (typeof ECHO_SCHEDULE_OPTIONS)[number], fallback?: number): number => {
    const v = raw(name);
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : undefined;
    if (n === undefined) {
      if (fallback !== undefined && v === undefined) return fallback;
      errors.push(`Réglage ${ECHO_OPTION_PREFIX}${name} manquant ou invalide.`);
      return Number.NaN;
    }
    return n;
  };

  const id = text("schedule_id");
  if (id === undefined || !SCHEDULE_ID.test(id)) errors.push("Identifiant de rapport programmé manquant ou invalide.");

  const boardId = text("board_id") ?? (delegation.boardIds.length === 1 ? delegation.boardIds[0] : undefined);
  if (boardId === undefined) errors.push("Board du rapport manquant.");

  const template = text("template");
  if (template === undefined || !SCHEDULED_TEMPLATES.includes(template as ScheduledTemplateId)) errors.push("Modèle de rapport non programmable.");

  let cadence: Cadence | null = null;
  switch (text("cadence")) {
    case "daily":
      cadence = { kind: "daily", weekdaysOnly: false };
      break;
    case "weekdays":
      cadence = { kind: "daily", weekdaysOnly: true };
      break;
    case "weekly":
      cadence = { kind: "weekly", weekday: int("weekday", 1) };
      break;
    case "sprint": {
      const anchor = text("sprint_anchor");
      if (anchor === undefined || !isIsoDate(anchor)) errors.push("Début de sprint manquant ou invalide.");
      else cadence = { kind: "sprint", lengthDays: int("sprint_days"), anchor };
      break;
    }
    default:
      errors.push("Cadence manquante ou inconnue.");
  }

  let delivery: Delivery | null = null;
  switch (text("delivery")) {
    case "card": {
      const listId = text("list_id") ?? delegation.listId ?? undefined;
      if (listId === undefined) errors.push("Liste de dépôt manquante.");
      else delivery = { kind: "card", listId };
      break;
    }
    case "notification":
      delivery = { kind: "notification" };
      break;
    default:
      errors.push("Forme de dépôt manquante ou inconnue.");
  }

  const hour = int("hour");
  const minute = int("minute", 0);
  if (errors.length > 0 || id === undefined || boardId === undefined || cadence === null || delivery === null) return { ok: false, errors };

  const schedule: ScheduledReport = {
    id,
    boardId,
    authorUserId: ctx.user.id,
    delegationId: delegation.id,
    template: template as ScheduledTemplateId,
    cadence,
    hour,
    minute,
    timezone: text("timezone") ?? ctx.user.timeZone,
    delivery,
    status: "active",
  };
  const invalid = validateSchedule(schedule);
  return invalid.length > 0 ? { ok: false, errors: invalid } : { ok: true, schedule };
}

/** Board relu avec le jeton délégué : accès, et son nom pour la consigne. */
export async function readBoardAccess(reader: OrqeaReader, boardId: string): Promise<{ readonly access: BoardAccess; readonly name?: string }> {
  try {
    const body = await reader.get<unknown>("listLists", { boardId });
    const board = typeof body === "object" && body !== null ? (body as { board?: unknown }).board : undefined;
    const name = typeof board === "object" && board !== null ? ((board as { title?: unknown; name?: unknown }).title ?? (board as { name?: unknown }).name) : undefined;
    return typeof name === "string" && name.trim() !== "" ? { access: "ok", name: name.trim().slice(0, 120) } : { access: "ok" };
  } catch (err) {
    if (err instanceof OrqeaError && err.code === "not_found") return { access: "not_found" };
    if (err instanceof OrqeaError && err.isAuthFailure) return { access: "unauthorized" };
    throw err;
  }
}

/** Code court d'un échec de `runScheduledReport` (jamais son message). */
function failureReason(error: string): string {
  if (error.startsWith("Dépôt")) return "deposit_failed";
  if (error.startsWith("Rédaction interrompue")) return "generation_interrupted";
  return "report_failed";
}

/** `runDeferred` d'Écho : un rapport programmé, de la délégation au dépôt. */
export async function runEchoDeferred(input: DeferredRunInput): Promise<DeferredRunOutcome> {
  if (input.trigger !== "schedule") return { status: "skipped", reason: "trigger_not_supported" };

  const parsed = scheduleFromDelegation(input.ctx);
  if (!parsed.ok) {
    input.logger.warn("echo.schedule_invalid", { count: parsed.errors.length });
    return { status: "stopped", reason: "schedule_invalid" };
  }
  const { schedule } = parsed;

  // Rattrapage : la dernière échéance passée seulement, une fois.
  const occurrence = latestDueOccurrence(schedule, input.now());
  if (!occurrence) return { status: "skipped", reason: "no_due_occurrence" };
  if (await input.store.isDone(occurrence.key)) return { status: "skipped", reason: "period_done" };

  let boardName: string | undefined;
  const outcome = await runScheduledReport(
    {
      store: input.store,
      // La passerelle a déjà échangé la délégation : le contexte est celui du jeton délégué.
      loadDelegation: async () => ({ status: "active", ctx: input.ctx }),
      checkBoardAccess: async (s) => {
        const board = await readBoardAccess(input.orqea, s.boardId);
        boardName = board.name;
        return board.access;
      },
      generate: (g) =>
        generateScheduledReport(
          {
            agent: input.agent,
            model: input.model,
            linkPolicy: input.linkPolicy,
            toolset: input.toolset(ECHO_SCHEDULED_TOOLS),
            ...(boardName !== undefined ? { boardName } : {}),
            now: input.now,
            logger: input.logger,
            signal: input.signal,
          },
          g,
        ),
      deposit: depositThroughTools(input.toolset(ECHO_DEPOSIT_TOOLS), { logger: input.logger, signal: input.signal }),
      // L'arrêt est rendu à l'exécuteur, qui le signale à Orqea.
      stopSchedule: async () => {},
    },
    { schedule, occurrenceDate: occurrence.date },
  );

  switch (outcome.status) {
    case "deposited":
      return { status: "completed", reason: "report_deposited" };
    case "withheld":
      return { status: "completed", reason: "report_withheld" };
    case "duplicate":
      return { status: "skipped", reason: "period_in_progress" };
    case "stopped":
      return { status: "stopped", reason: outcome.reason };
    case "failed":
      return { status: "failed", reason: failureReason(outcome.error), retryable: true };
  }
}
