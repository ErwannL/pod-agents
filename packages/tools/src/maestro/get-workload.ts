import { z } from "zod";
import {
  arrayOf,
  failureFromError,
  idOf,
  isClosed,
  isDueSoon,
  isFailure,
  isOverdue,
  loadSnapshot,
  openBoard,
  parseMembers,
  type BoardSnapshot,
  type MemberInfo,
} from "./board-data.ts";
import { LIMITS } from "./limits.ts";
import { OrqeaHttpError, defineMaestroTool, type MaestroToolContext, type ToolFailure } from "./ports.ts";
import { ROUTES } from "./routes.ts";

export const getWorkloadSchema = z
  .object({
    boardId: z.number().int().positive().describe("Identifiant du board (voir list_boards)."),
    horizonDays: z.number().int().min(1).max(60).default(LIMITS.dueSoonDays).describe("Horizon des « échéances proches », en jours (7 par défaut)."),
  })
  .strict();

export interface MemberLoad {
  readonly id: number;
  readonly name: string;
  readonly openCards: number;
  readonly dueSoon: number;
  readonly overdue: number;
  /** Temps Chrono **agrégé** du membre sur ce board (minutes) ; `null` si Orqea ne le donne pas. Jamais détaillé. */
  readonly trackedMinutes: number | null;
}

export interface LoadCounts {
  readonly openCards: number;
  readonly dueSoon: number;
  readonly overdue: number;
}

export interface GetWorkloadResult {
  readonly ok: true;
  readonly now: string;
  readonly board: { readonly id: number; readonly title: string };
  readonly horizonDays: number;
  /** `orqea` : route de charge d'Orqea ; `estimation` : calculé depuis les cartes, sans Chrono. */
  readonly source: "orqea" | "estimation";
  readonly chronoPeriodDays: number | null;
  readonly members: readonly MemberLoad[];
  readonly unassigned: LoadCounts;
  readonly note?: string;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** Lit la route de charge en ne gardant que des agrégats (liste blanche de champs). */
function fromRoute(body: unknown, members: readonly MemberInfo[]): Pick<GetWorkloadResult, "members" | "unassigned" | "chronoPeriodDays"> {
  const names = new Map(members.map((m) => [m.id, m.name]));
  const out: MemberLoad[] = [];
  for (const raw of arrayOf(body, "members")) {
    const id = idOf(raw.user_id ?? raw.member_id ?? raw.id);
    if (id === null || out.some((m) => m.id === id)) continue;
    const secs = raw.tracked_seconds;
    out.push({
      id,
      name: names.get(id) ?? `Membre n°${id}`,
      openCards: count(raw.open_cards),
      dueSoon: count(raw.due_soon),
      overdue: count(raw.overdue),
      trackedMinutes: typeof secs === "number" && Number.isFinite(secs) && secs >= 0 ? Math.round(secs / 60) : null,
    });
  }
  // Les membres sans carte n'apparaissent peut-être pas dans la route : on les ajoute à zéro.
  for (const m of members) {
    if (!out.some((x) => x.id === m.id)) out.push({ id: m.id, name: m.name, openCards: 0, dueSoon: 0, overdue: 0, trackedMinutes: null });
  }
  const u = typeof body === "object" && body !== null ? (body as Record<string, unknown>).unassigned : undefined;
  const ur = typeof u === "object" && u !== null ? (u as Record<string, unknown>) : {};
  const period = typeof body === "object" && body !== null ? (body as Record<string, unknown>).chrono_period_days : undefined;
  return {
    members: out,
    unassigned: { openCards: count(ur.open_cards), dueSoon: count(ur.due_soon), overdue: count(ur.overdue) },
    chronoPeriodDays: typeof period === "number" ? period : null,
  };
}

/** Repli : charge calculée depuis les cartes du board (aucun temps Chrono). */
export function estimateWorkload(snap: BoardSnapshot, now: Date, horizonDays: number): Pick<GetWorkloadResult, "members" | "unassigned"> {
  const per = new Map<number, { openCards: number; dueSoon: number; overdue: number }>();
  for (const m of snap.members) per.set(m.id, { openCards: 0, dueSoon: 0, overdue: 0 });
  const unassigned = { openCards: 0, dueSoon: 0, overdue: 0 };
  for (const c of snap.cards) {
    if (isClosed(c, snap.lists)) continue;
    const late = isOverdue(c, now);
    const soon = isDueSoon(c, now, horizonDays);
    const targets = c.assigneeIds.length ? c.assigneeIds.map((id) => {
      let e = per.get(id);
      if (!e) per.set(id, (e = { openCards: 0, dueSoon: 0, overdue: 0 }));
      return e;
    }) : [unassigned];
    for (const t of targets) {
      t.openCards += 1;
      if (late) t.overdue += 1;
      if (soon) t.dueSoon += 1;
    }
  }
  const names = new Map(snap.members.map((m) => [m.id, m.name]));
  return {
    members: [...per.entries()].map(([id, v]) => ({ id, name: names.get(id) ?? `Membre n°${id}`, ...v, trackedMinutes: null })),
    unassigned,
  };
}

async function readWorkloadRoute(ctx: MaestroToolContext, boardId: number, horizonDays: number): Promise<unknown> {
  try {
    return await ctx.orqea.get(ROUTES.workload(boardId), { horizon_days: horizonDays });
  } catch (err) {
    // Le board vient d'être ouvert : un 404 ici veut dire « route absente » (repli), pas « hors droits ».
    if (err instanceof OrqeaHttpError && (err.status === 404 || err.status === 405 || err.status === 501 || (err.status === 403 && err.code === "TOKEN_SCOPE"))) {
      return undefined;
    }
    throw err;
  }
}

export const getWorkload = defineMaestroTool({
  name: "get_workload",
  level: "read",
  description:
    "Charge par membre d'un board : cartes ouvertes, échéances proches, cartes en retard, et temps Chrono agrégé " +
    "(un total par membre, jamais le détail). Si Orqea n'a pas encore la route de charge, l'outil fait une estimation " +
    "depuis les cartes, sans Chrono (source: estimation). Board hors droits : not_found.",
  schema: getWorkloadSchema,
  handler: async (input, ctx): Promise<GetWorkloadResult | ToolFailure> => {
    const opened = await openBoard(ctx, input.boardId);
    if (isFailure(opened)) return opened;
    const now = ctx.now();
    try {
      const [routeBody, membersBody] = await Promise.all([
        readWorkloadRoute(ctx, input.boardId, input.horizonDays),
        ctx.orqea.get(ROUTES.members(input.boardId)),
      ]);
      const members = parseMembers(membersBody);
      if (routeBody !== undefined) {
        return {
          ok: true,
          now: now.toISOString(),
          board: opened.board,
          horizonDays: input.horizonDays,
          source: "orqea",
          ...fromRoute(routeBody, members),
        };
      }
    } catch (err) {
      return failureFromError(err, ctx);
    }
    const snap = await loadSnapshot(ctx, opened, { lists: true, members: true, cards: true });
    if (isFailure(snap)) return snap;
    return {
      ok: true,
      now: now.toISOString(),
      board: opened.board,
      horizonDays: input.horizonDays,
      source: "estimation",
      chronoPeriodDays: null,
      ...estimateWorkload(snap, now, input.horizonDays),
      note: "Estimation depuis les cartes du board : le temps Chrono n'est pas disponible.",
    };
  },
});
