// ─────────────────────────────────────────────────────────────────────────────────────────────
// CATALOGUE UNIQUE des routes Orqea appelées par le Pod.
//
// ⚠️  TOUTES CES ROUTES SONT « À CONFIRMER CONTRE workRoutes.js ».
//     Le code d'Orqea (`backend/src/routes/api/work/workRoutes.js`, monté sous `/api/mcp` et
//     `/api/ext`) n'était pas lisible quand ce catalogue a été écrit. Les chemins, paramètres et
//     formes de réponse ci-dessous sont déduits des outils du connecteur MCP d'Orqea
//     (`list_boards`, `list_my_tasks {all, board_id}`, `get_task {card_id}`, `list_lists {board_id}`,
//     `list_labels {board_id}`, `list_priorities {board_id}`, `list_notifications {after}`,
//     `get_timer {}`) et du cahier des charges. Les normaliseurs de `@pod/tools` acceptent les
//     variantes de nommage (snake_case / camelCase) pour absorber les écarts.
//
// Règles :
//   - Aucune autre route n'est appelée par le Pod : le client refuse toute clé hors catalogue.
//   - Les outils n'ont accès qu'aux routes `tool: true` (lecture GET seulement, aucune écriture).
//   - Jamais `orqea_api` (passe-plat) ni requête HTTP libre (SEC-04).
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type HttpMethod = "GET" | "POST";

export interface OrqeaRoute {
  readonly method: HttpMethod;
  /** Chemin avec paramètres `:nom` (valeurs validées et encodées par le client). */
  readonly path: string;
  /** Paramètres de requête admis (les autres sont refusés). */
  readonly query: readonly string[];
  /** Route lisible par un outil (GET uniquement). */
  readonly tool: boolean;
  /** État de la route côté Orqea. */
  readonly status: "à confirmer contre workRoutes.js" | "à créer dans Orqea";
  readonly note: string;
}

const route = (r: OrqeaRoute): OrqeaRoute => Object.freeze(r);

export const ORQEA_ROUTES = Object.freeze({
  // ── Identité ─────────────────────────────────────────────────────────────────────────────
  me: route({
    method: "GET",
    path: "/api/me",
    query: [],
    tool: false,
    status: "à confirmer contre workRoutes.js",
    note:
      "Validation du jeton pod par la passerelle (cahier). Orqea a déjà `GET /api/v1/me` (ME_SCOPES) : " +
      "si `/api/me` n'admet pas la portée pod, pointer ici `/api/v1/me` et y ajouter `pod`.",
  }),

  // ── Lectures de travail (outils) ─────────────────────────────────────────────────────────
  listBoards: route({
    method: "GET",
    path: "/api/mcp/boards",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_boards. Attendu : boards owner/membre, avec un drapeau `encrypted` et sans titre en clair pour un board chiffré.",
  }),
  listMyTasks: route({
    method: "GET",
    path: "/api/mcp/tasks",
    query: ["board_id", "all"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_my_tasks {all, board_id}. Le Pod n'envoie jamais all=true pour Kéa V1 (cartes assignées seulement).",
  }),
  getTask: route({
    method: "GET",
    path: "/api/mcp/tasks/:taskId",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP get_task {card_id}. 404 si la carte est hors des droits (jamais 403).",
  }),
  searchTasks: route({
    method: "GET",
    path: "/api/mcp/search",
    query: ["q", "board_id", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    note:
      "Pas d'équivalent MCP : à brancher sur `search_cards` de l'assistant ou la recherche globale, " +
      "filtrée par les boards accessibles AU MOMENT de la requête (SEC-07), boards chiffrés exclus et comptés.",
  }),
  listLists: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/lists",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_lists {board_id}.",
  }),
  listLabels: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/labels",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_labels {board_id}.",
  }),
  listPriorities: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/priorities",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_priorities {board_id}.",
  }),
  listActivity: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/activity",
    query: ["since", "until", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    note: "Faits typés seulement (comme les fils d'accueil), JAMAIS `activities.details`. Le Pod filtre aussi par liste blanche.",
  }),
  listNotifications: route({
    method: "GET",
    path: "/api/mcp/notifications",
    query: ["after", "limit"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_notifications {after}.",
  }),
  getTimer: route({
    method: "GET",
    path: "/api/mcp/timer",
    query: ["task_id"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note:
      "MCP get_timer {} (minuteur en cours). Le temps passé par carte (`task_id`) est à ajouter : " +
      "uniquement le temps du porteur du jeton (Chrono ne montre à chacun que son temps).",
  }),

  // ── Quota et source du modèle (passerelle seulement) ─────────────────────────────────────
  consumeAiExecution: route({
    method: "POST",
    path: "/api/pod/ai-executions",
    query: [],
    tool: false,
    status: "à créer dans Orqea",
    note:
      "Décompte d'une exécution sur le quota IA du plan (`requireAiExecution`). 200 = accordé ; " +
      "402/429 `{ code: 'AI_QUOTA_EXCEEDED', upgradeUrl }` = refusé, relayé tel quel à l'utilisateur.",
  }),
  getAiSource: route({
    method: "GET",
    path: "/api/pod/ai-source",
    query: [],
    tool: false,
    status: "à créer dans Orqea",
    note: "Question ouverte : source du modèle de l'utilisateur (`resolveAiSource`). Non appelée par défaut (POD_AI_SOURCE=env).",
  }),
});

export type OrqeaRouteKey = keyof typeof ORQEA_ROUTES;

/** Routes qu'un outil peut lire (GET, `tool: true`). */
export type ToolRouteKey =
  | "listBoards"
  | "listMyTasks"
  | "getTask"
  | "searchTasks"
  | "listLists"
  | "listLabels"
  | "listPriorities"
  | "listActivity"
  | "listNotifications"
  | "getTimer";

export const TOOL_ROUTE_KEYS: readonly ToolRouteKey[] = Object.freeze(
  (Object.keys(ORQEA_ROUTES) as OrqeaRouteKey[]).filter(
    (k): k is ToolRouteKey => ORQEA_ROUTES[k].tool && ORQEA_ROUTES[k].method === "GET",
  ),
);
