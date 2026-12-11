/**
 * Routes d'Orqea que Maestro cite.
 *
 * LECTURES : uniquement par clé du catalogue du socle (`ORQEA_ROUTES`, `packages/core/src/orqea/routes.ts`),
 * via `ctx.orqea.get(clé, paramètres)`. Clés lues par Maestro :
 *   - partagées : `listLists`, `listLabels`, `listPriorities`, `getTask` ;
 *   - ajoutées pour Maestro : `getBoard`, `listBoardMembers`, `listBoardCards` (à créer, contrat §2),
 *     `listListCards` (repli de la précédente), `getBoardWorkload` (à créer, contrat §3),
 *     `listBoardRules`, `getRulesCatalog`.
 * État de chacune et route publique équivalente : dans le catalogue et `agents/maestro/ORQEA_CONTRAT.md`.
 *
 * ÉCRITURES : jamais par le Pod. Les chemins ci-dessous ne servent qu'à décrire ce que le FRONT
 * enverra, avec la session de l'utilisateur, après confirmation (propositions `@pod/proposals`).
 */
const id = (n: number) => encodeURIComponent(String(n));

/** Chemins publics d'écriture cités par les étapes d'un plan et par une règle proposée. */
export const WRITE_ROUTES = {
  createCard: "/api/cards",
  createList: "/api/lists",
  bulk: "/api/cards/bulk",
  updateCard: (cardId: number) => `/api/cards/${id(cardId)}`,
  /** Modèle de chemin (`@pod/proposals`) de la création d'une règle. */
  createRuleTemplate: "/api/boards/:boardId/rules",
  /** [À CRÉER dans Orqea] Application d'un plan entier en une transaction (contrat §5.1). */
  plan: "/api/cards/plan",
} as const;
