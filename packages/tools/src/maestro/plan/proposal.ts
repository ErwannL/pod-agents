/**
 * La proposition de plan : ce que le front affiche (vue de plan), exécute et sait annuler.
 * Elle est autonome : décocher des lignes se recalcule sans relire le board (`compileSelection`).
 */
import type { BoardSnapshot, CardState } from "../board-data.ts";
import { LIMITS } from "../limits.ts";
import { compilePlan } from "./compile.ts";
import { addMetrics, boardMetrics, rowDelta } from "./metrics.ts";
import { buildUndo } from "./undo.ts";
import { DEFAULT_ARCHIVE_TITLE, type ValidatedPlan } from "./validate.ts";
import type { Change, CompiledStep, MetricsVector, PlanContext, PlanRow, UndoPlan } from "./types.ts";

export const MAESTRO_AGENT_HEADER = "X-Orqea-Agent";
export const MAESTRO_PROPOSAL_HEADER = "X-Orqea-Agent-Proposal";

export interface ProposalRow {
  readonly index: number;
  readonly action: PlanRow["action"];
  readonly cardId: number | null;
  readonly ref: string | null;
  /** Titre de la carte avant le plan (ou titre de la carte créée). */
  readonly cardTitle: string;
  readonly listId: number | null;
  readonly description?: string | undefined;
  readonly changes: readonly Change[];
  readonly reason: string;
  /** Faux si une partie de la ligne survit à l'annulation (voir `undo.irreversible`). */
  readonly reversible: boolean;
  readonly metricsDelta: MetricsVector;
}

export interface PlanProposal {
  readonly type: "maestro.plan";
  readonly version: 1;
  readonly id: string;
  readonly agent: "maestro";
  readonly createdAt: string;
  /** Au-delà, le front n'applique plus le plan (une absence de réponse n'exécute rien). */
  readonly expiresAt: string;
  readonly board: { readonly id: number; readonly title: string };
  readonly title: string;
  readonly summary: string;
  readonly rows: readonly ProposalRow[];
  /** Étapes de l'aller pour **toutes** les lignes ; `compileSelection` pour une sélection. */
  readonly steps: readonly CompiledStep[];
  readonly undo: UndoPlan;
  readonly metrics: {
    readonly horizonDays: number;
    readonly before: MetricsVector;
    readonly after: MetricsVector;
    /** Board trop grand pour être lu en entier : chiffres partiels. */
    readonly partial: boolean;
  };
  /** Libellés des ids cités, pour que le front rende les lignes sans relire le board. */
  readonly names: {
    readonly lists: Readonly<Record<string, string>>;
    readonly labels: Readonly<Record<string, string>>;
    readonly priorities: Readonly<Record<string, string>>;
    readonly members: Readonly<Record<string, string>>;
  };
  /** En-têtes à joindre à chaque requête de l'aller et de l'annulation (traçabilité SEC-15). */
  readonly headers: Readonly<Record<string, string>>;
  /** Exécution par le front : étapes dans l'ordre, arrêt à la première en échec, annulation proposée aussitôt. */
  readonly execution: { readonly mode: "sequential_stop_on_error" };
  readonly context: PlanContext;
}

const record = (items: readonly { id: number; title?: string; name?: string }[]) =>
  Object.fromEntries(items.map((i) => [String(i.id), i.title ?? i.name ?? ""]));

/** Assemble la proposition d'un plan validé. Pure. */
export function buildPlanProposal(args: {
  id: string;
  now: Date;
  plan: ValidatedPlan;
  snapshot: BoardSnapshot;
}): PlanProposal {
  const { plan, snapshot, now } = args;
  const archive = snapshot.lists.find((l) => l.kind === "archive");
  const before: Record<string, CardState> = {};
  for (const s of plan.sims) if (s.before) before[String(s.before.id)] = s.before;
  const context: PlanContext = {
    boardId: plan.boardId,
    archiveList: archive ? { id: archive.id, title: archive.title } : null,
    archiveListTitle: DEFAULT_ARCHIVE_TITLE,
    before,
  };
  const horizonDays = LIMITS.dueSoonDays;
  const metricsBefore = boardMetrics(snapshot.cards, snapshot.lists, snapshot.members.map((m) => m.id), now, horizonDays);
  const undo = buildUndo(plan.rows, context);
  const irreversibleRows = new Set(undo.irreversible.map((p) => p.row));
  const rows: ProposalRow[] = plan.rows.map((row, k) => {
    const sim = plan.sims[k];
    if (!sim) throw new Error("simulation manquante");
    return {
      index: row.index,
      action: row.action,
      cardId: row.action === "create" ? null : row.cardId,
      ref: row.action === "create" ? row.ref : null,
      cardTitle: row.action === "create" ? row.title : (sim.before?.title ?? ""),
      listId: row.action === "create" ? row.listId : (sim.before?.listId ?? null),
      ...(row.action === "create" && row.description !== undefined ? { description: row.description } : {}),
      changes: row.action === "archive" ? [] : row.changes,
      reason: row.reason,
      reversible: !irreversibleRows.has(row.index),
      metricsDelta: rowDelta(sim.before, sim.after, plan.simLists, now, horizonDays),
    };
  });
  return {
    type: "maestro.plan",
    version: 1,
    id: args.id,
    agent: "maestro",
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + LIMITS.proposalTtlMs).toISOString(),
    board: snapshot.board,
    title: plan.title,
    summary: plan.summary,
    rows,
    steps: compilePlan(plan.rows, context),
    undo,
    metrics: {
      horizonDays,
      before: metricsBefore,
      after: addMetrics(metricsBefore, ...rows.map((r) => r.metricsDelta)),
      partial: snapshot.truncated,
    },
    names: {
      lists: record(snapshot.lists),
      labels: record(snapshot.labels),
      priorities: record(snapshot.priorities),
      members: record(snapshot.members),
    },
    headers: { [MAESTRO_AGENT_HEADER]: "maestro", [MAESTRO_PROPOSAL_HEADER]: args.id },
    execution: { mode: "sequential_stop_on_error" },
    context,
  };
}

/** Reconstitue les lignes de plan d'une proposition (pour recompiler une sélection). */
export function rowsOf(proposal: PlanProposal): PlanRow[] {
  return proposal.rows.map((r): PlanRow => {
    if (r.action === "create") {
      return {
        index: r.index,
        action: "create",
        ref: r.ref ?? `new-${r.index}`,
        listId: r.listId ?? 0,
        title: r.cardTitle,
        ...(r.description !== undefined ? { description: r.description } : {}),
        changes: r.changes,
        reason: r.reason,
      };
    }
    if (r.action === "archive") return { index: r.index, action: "archive", cardId: r.cardId ?? 0, reason: r.reason };
    return { index: r.index, action: "update", cardId: r.cardId ?? 0, changes: r.changes, reason: r.reason };
  });
}

/**
 * Cases décochées : étapes, annulation et chiffres de la seule sélection. Pure, sans lecture du
 * board : le front (ou la passerelle) l'appelle à chaque changement de sélection.
 */
export function compileSelection(
  proposal: PlanProposal,
  selected: readonly number[],
): { steps: CompiledStep[]; undo: UndoPlan; metricsAfter: MetricsVector } {
  const keep = new Set(selected);
  const rows = rowsOf(proposal).filter((r) => keep.has(r.index));
  return {
    steps: compilePlan(rows, proposal.context),
    undo: buildUndo(rows, proposal.context),
    metricsAfter: addMetrics(proposal.metrics.before, ...proposal.rows.filter((r) => keep.has(r.index)).map((r) => r.metricsDelta)),
  };
}
