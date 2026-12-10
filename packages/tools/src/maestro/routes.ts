/**
 * Toutes les routes d'Orqea que Maestro lit, en un seul endroit.
 *
 * Chemins de `GET /api` (lu le 2026-12-10). Si le Pod passe par les routes de travail montées
 * sous `/api/mcp` (cahier commun, « Routes lues »), seul ce fichier change.
 * Les routes marquées [À CRÉER] sont décrites dans `agents/maestro/ORQEA_CONTRAT.md`.
 */
const id = (n: number) => encodeURIComponent(String(n));

export const ROUTES = {
  /** `{ board, access }` ; 404 hors droits. Doit porter `encrypted` (contrat §1). */
  board: (boardId: number) => `/api/boards/${id(boardId)}`,
  /** `{ lists }` ou tableau. */
  lists: () => `/api/lists`,
  /** `{ cards }` ou tableau ; repli quand `boardTasks` n'existe pas. */
  cards: () => `/api/cards`,
  /** Détail d'une carte (validation d'un plan sur un board de plus de 1000 cartes). */
  card: (cardId: number) => `/api/cards/${id(cardId)}`,
  labels: (boardId: number) => `/api/boards/${id(boardId)}/labels`,
  /** Supposée exister (outil MCP `list_priorities`) ; contrat §6. */
  priorities: (boardId: number) => `/api/boards/${id(boardId)}/priorities`,
  members: (boardId: number) => `/api/boards/${id(boardId)}/members`,
  /** [À CRÉER] Cartes d'un board, résumé sans description longue (contrat §2). */
  boardTasks: (boardId: number) => `/api/boards/${id(boardId)}/tasks`,
  /** [À CRÉER] Charge par membre, Chrono agrégé (contrat §3). */
  workload: (boardId: number) => `/api/boards/${id(boardId)}/workload`,
  /** `{ rules, canEdit }`. */
  rules: (boardId: number) => `/api/boards/${id(boardId)}/rules`,
  rulesCatalog: () => `/api/rules/catalog`,
} as const;

/** Routes d'écriture que les **propositions** citent (exécutées par le front, jamais par le Pod). */
export const WRITE_ROUTES = {
  createCard: "/api/cards",
  createList: "/api/lists",
  bulk: "/api/cards/bulk",
  updateCard: (cardId: number) => `/api/cards/${id(cardId)}`,
  createRule: (boardId: number) => `/api/boards/${id(boardId)}/rules`,
} as const;
