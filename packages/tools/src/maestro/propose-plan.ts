import { MAX_PROPOSAL_BODY_BYTES, buildProposal } from "@pod/proposals";
import {
  failure,
  failureFromError,
  isFailure,
  loadSnapshot,
  openBoard,
  parseCard,
  routeUnavailable,
  type BoardSnapshot,
  type CardState,
} from "./board-data.ts";
import { LIMITS } from "./limits.ts";
import { defineMaestroTool, type MaestroToolContext, type ProposeOutcome, type ToolFailure } from "./ports.ts";
import { PLAN_OPERATION, buildPlanBody, planBodyBytes } from "./plan/proposal.ts";
import { proposePlanSchema, type PlanInput } from "./plan/schema.ts";
import { validatePlan } from "./plan/validate.ts";

export const DEFAULT_COMPLEXITIES = ["light", "medium", "high"] as const;

/** Complexités admises : celles du catalogue d'Orqea, sinon les valeurs connues au 2026-12-10. */
export async function readComplexities(ctx: MaestroToolContext): Promise<string[]> {
  try {
    const body = await ctx.orqea.get("getRulesCatalog");
    const list = typeof body === "object" && body !== null ? (body as { complexities?: unknown }).complexities : undefined;
    if (Array.isArray(list) && list.every((x) => typeof x === "string") && list.length > 0) return list;
  } catch (err) {
    if (!routeUnavailable(err)) throw err;
  }
  return [...DEFAULT_COMPLEXITIES];
}

/**
 * Board de plus de `LIMITS.snapshotMaxCards` cartes : les cartes citées absentes de la
 * photographie sont lues une à une (`getTask`) et gardées seulement si leur liste est sur ce board.
 */
async function completeCitedCards(ctx: MaestroToolContext, snap: BoardSnapshot, input: PlanInput): Promise<BoardSnapshot> {
  if (!snap.truncated) return snap;
  const known = new Set(snap.cards.map((c) => c.id));
  const listIds = new Set(snap.lists.map((l) => l.id));
  const missing = [...new Set(input.operations.flatMap((o) => (o.action === "create" ? [] : [o.cardId])))].filter((id) => !known.has(id));
  const extra: CardState[] = [];
  for (const id of missing) {
    try {
      const body = await ctx.orqea.get("getTask", { taskId: id });
      const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const raw = b.task ?? b.card ?? body;
      const card = typeof raw === "object" && raw !== null ? parseCard(raw as Record<string, unknown>) : null;
      if (card && listIds.has(card.listId)) extra.push(card);
    } catch (err) {
      if (!routeUnavailable(err)) throw err;
    }
  }
  return { ...snap, cards: [...snap.cards, ...extra] };
}

const rejected = (f: ToolFailure): ProposeOutcome => ({ kind: "rejected", failure: f });

export const proposePlan = defineMaestroTool({
  name: "propose_plan",
  level: "propose",
  activity: { fr: "prépare un plan…", en: "is drafting a plan…" },
  description: [
    "Propose un plan d'opérations sur UN board : créer des cartes, modifier des cartes existantes (déplacer, assigner,",
    "dater, prioriser, étiqueter, complexité, titre, ajouter des éléments de checklist), archiver. Rien n'est exécuté :",
    "le plan est validé puis montré à l'utilisateur, qui l'applique d'un geste et peut l'annuler pendant 10 minutes.",
    `Règles : ${LIMITS.maxOperations} opérations au plus, ${LIMITS.maxCreations} créations au plus (sinon découpez en deux temps),`,
    "une seule opération par carte (regroupez ses changements), une raison courte par opération, aucun delete (utilisez archive),",
    "aucune échéance passée, dates ISO 8601 avec fuseau, et uniquement des ids lus avec vos outils sur CE board.",
    "Les changements reprennent le catalogue de POST /api/cards/bulk, les personnes étant désignées par member_ids.",
    "Un plan invalide n'est pas montré : corrigez les problèmes listés et reproposez. Un plan trop volumineux pour être",
    "montré (plan_too_large) se propose en deux temps. En cas de succès, l'outil rend le résumé chiffré montré à l'utilisateur.",
  ].join(" "),
  schema: proposePlanSchema,
  handler: async (input, ctx): Promise<ProposeOutcome> => {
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
      return rejected(failureFromError(err));
    }
    const now = ctx.now();
    const result = validatePlan(input, { boardId: snap.board.id, ...snap, complexities }, now);
    if (!result.ok) {
      return rejected({
        ...failure("invalid_plan", "Plan non montré à l'utilisateur : corrigez les problèmes listés puis reproposez le plan complet."),
        issues: result.issues,
      });
    }
    const body = buildPlanBody({ now, plan: result.plan, snapshot: snap });
    const bytes = planBodyBytes(body);
    if (bytes > MAX_PROPOSAL_BODY_BYTES) {
      // Limite de @pod/proposals (corps d'une proposition) : le plan ne peut pas être montré tel quel.
      const fit = Math.max(1, Math.floor((body.rows.length * MAX_PROPOSAL_BODY_BYTES * 0.85) / bytes));
      return rejected(
        failure(
          "plan_too_large",
          `Plan non montré : trop volumineux pour une proposition (${bytes} octets, au plus ${MAX_PROPOSAL_BODY_BYTES}). ` +
            `Proposez-le en deux temps : un premier plan d'environ ${fit} opérations (raisons plus courtes, descriptions des cartes créées plus brèves), ` +
            "puis annoncez à l'utilisateur le second, à proposer après application du premier.",
        ),
      );
    }
    const proposal = buildProposal(PLAN_OPERATION, { agentId: ctx.agentId, tool: "propose_plan", params: {}, body, locale: ctx.locale, now });
    return { kind: "proposal", proposal };
  },
});
