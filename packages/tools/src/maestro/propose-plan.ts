import {
  failure,
  failureFromError,
  isFailure,
  loadSnapshot,
  openBoard,
  parseCard,
  type BoardSnapshot,
  type CardState,
} from "./board-data.js";
import { LIMITS } from "./limits.js";
import { defineMaestroTool, OrqeaHttpError, type MaestroToolContext, type ProposeOutcome, type ToolFailure } from "./ports.js";
import { buildPlanProposal, type PlanProposal } from "./plan/proposal.js";
import { proposePlanSchema, type PlanInput } from "./plan/schema.js";
import { validatePlan } from "./plan/validate.js";
import { ROUTES } from "./routes.js";

export const DEFAULT_COMPLEXITIES = ["light", "medium", "high"] as const;

/** Complexités admises : celles du catalogue d'Orqea, sinon les valeurs connues au 2026-12-10. */
export async function readComplexities(ctx: MaestroToolContext): Promise<string[]> {
  try {
    const body = await ctx.orqea.get(ROUTES.rulesCatalog());
    const list = typeof body === "object" && body !== null ? (body as { complexities?: unknown }).complexities : undefined;
    if (Array.isArray(list) && list.every((x) => typeof x === "string") && list.length > 0) return list as string[];
  } catch (err) {
    if (!(err instanceof OrqeaHttpError) || err.status === 401) throw err;
  }
  return [...DEFAULT_COMPLEXITIES];
}

/**
 * Board de plus de `LIMITS.snapshotMaxCards` cartes : les cartes citées absentes de la
 * photographie sont lues une à une et gardées seulement si leur liste est sur ce board.
 */
async function completeCitedCards(ctx: MaestroToolContext, snap: BoardSnapshot, input: PlanInput): Promise<BoardSnapshot> {
  if (!snap.truncated) return snap;
  const known = new Set(snap.cards.map((c) => c.id));
  const listIds = new Set(snap.lists.map((l) => l.id));
  const missing = [...new Set(input.operations.flatMap((o) => (o.action === "create" ? [] : [o.cardId])))].filter((id) => !known.has(id));
  const extra: CardState[] = [];
  for (const id of missing) {
    try {
      const body = await ctx.orqea.get(ROUTES.card(id));
      const raw = typeof body === "object" && body !== null && "card" in body ? (body as { card: unknown }).card : body;
      const card = typeof raw === "object" && raw !== null ? parseCard(raw as Record<string, unknown>) : null;
      if (card && listIds.has(card.listId)) extra.push(card);
    } catch (err) {
      if (!(err instanceof OrqeaHttpError) || (err.status !== 404 && err.status !== 403)) throw err;
    }
  }
  return { ...snap, cards: [...snap.cards, ...extra] };
}

export interface PlanProposedForModel {
  readonly ok: true;
  readonly status: "proposed";
  readonly proposalId: string;
  readonly now: string;
  readonly message: string;
  readonly operations: number;
  readonly creations: number;
  readonly updates: number;
  readonly archives: number;
  readonly steps: number;
  readonly metrics: {
    readonly board: { readonly before: PlanProposal["metrics"]["before"]["board"]; readonly after: PlanProposal["metrics"]["after"]["board"] };
    readonly members: readonly {
      readonly id: number;
      readonly name: string;
      readonly openBefore: number;
      readonly openAfter: number;
      readonly overdueBefore: number;
      readonly overdueAfter: number;
    }[];
    readonly partial: boolean;
  };
  readonly irreversible: readonly { readonly row: number; readonly what: string }[];
}

export function summarizeForModel(p: PlanProposal): PlanProposedForModel {
  const count = (a: string) => p.rows.filter((r) => r.action === a).length;
  const ids = new Set([...Object.keys(p.metrics.before.members), ...Object.keys(p.metrics.after.members)]);
  const members = [...ids].map((k) => {
    const b = p.metrics.before.members[k] ?? { openCards: 0, overdue: 0, dueSoon: 0 };
    const a = p.metrics.after.members[k] ?? { openCards: 0, overdue: 0, dueSoon: 0 };
    return {
      id: Number(k),
      name: p.names.members[k] ?? `Membre n°${k}`,
      openBefore: b.openCards,
      openAfter: a.openCards,
      overdueBefore: b.overdue,
      overdueAfter: a.overdue,
    };
  });
  return {
    ok: true,
    status: "proposed",
    proposalId: p.id,
    now: p.createdAt,
    message:
      "Plan valide, affiché à l'utilisateur dans la vue de plan. Rien n'est appliqué tant qu'il n'a pas cliqué sur « Appliquer » ; " +
      `il pourra l'annuler pendant ${LIMITS.undoWindowSeconds / 60} minutes. Résumez le plan et ses chiffres clés, sans le recopier ligne à ligne.`,
    operations: p.rows.length,
    creations: count("create"),
    updates: count("update"),
    archives: count("archive"),
    steps: p.steps.length,
    metrics: { board: { before: p.metrics.before.board, after: p.metrics.after.board }, members, partial: p.metrics.partial },
    irreversible: p.undo.irreversible.map((x) => ({ row: x.row, what: x.what })),
  };
}

const rejected = (f: ToolFailure): ProposeOutcome<PlanProposal> => ({ kind: "rejected", forModel: f });

export const proposePlan = defineMaestroTool({
  name: "propose_plan",
  level: "propose",
  description: [
    "Propose un plan d'opérations sur UN board : créer des cartes, modifier des cartes existantes (déplacer, assigner,",
    "dater, prioriser, étiqueter, complexité, titre, ajouter des éléments de checklist), archiver. Rien n'est exécuté :",
    "le plan est validé puis montré à l'utilisateur, qui l'applique d'un geste et peut l'annuler pendant 10 minutes.",
    `Règles : ${LIMITS.maxOperations} opérations au plus, ${LIMITS.maxCreations} créations au plus (sinon découpez en deux temps),`,
    "une seule opération par carte (regroupez ses changements), une raison courte par opération, aucun delete (utilisez archive),",
    "aucune échéance passée, dates ISO 8601 avec fuseau, et uniquement des ids lus avec vos outils sur CE board.",
    "Les changements reprennent le catalogue de POST /api/cards/bulk, les personnes étant désignées par member_ids.",
    "Un plan invalide n'est pas montré : corrigez les problèmes listés (issues) et reproposez.",
  ].join(" "),
  schema: proposePlanSchema,
  handler: async (input, ctx): Promise<ProposeOutcome<PlanProposal>> => {
    const opened = await openBoard(ctx, input.boardId);
    if (isFailure(opened)) return rejected(opened);
    const first = await loadSnapshot(ctx, opened);
    if (isFailure(first)) return rejected(first);
    let snap: BoardSnapshot;
    let complexities: string[];
    try {
      snap = await completeCitedCards(ctx, first, input);
      complexities = await readComplexities(ctx);
    } catch (err) {
      return rejected(failureFromError(err, ctx));
    }
    const now = ctx.now();
    const result = validatePlan(input, { boardId: snap.board.id, ...snap, complexities }, now);
    if (!result.ok) {
      return rejected({
        ...failure("invalid_plan", "Plan non montré à l'utilisateur : corrigez les problèmes listés puis reproposez le plan complet.", ctx),
        issues: result.issues,
      });
    }
    const proposal = buildPlanProposal({ id: ctx.newId(), now, plan: result.plan, snapshot: snap });
    return { kind: "proposal", proposal, forModel: summarizeForModel(proposal) };
  },
});
