// ─────────────────────────────────────────────────────────────────────────────────────────────
// CATALOGUE UNIQUE des routes Orqea appelées par le Pod.
//
// Sources, confrontées le 2026-12-11 :
//   1. `GET /api` d'Orqea (index public des routes, copie `orqea-api-doc.json` du 2026-12-10) :
//      chemins, paramètres et parfois la forme de la réponse des routes PUBLIQUES `/api/...`.
//   2. Les outils du connecteur MCP d'Orqea (`list_boards`, `list_my_tasks {all, board_id}`,
//      `get_task {card_id}`, `list_lists {board_id}`, `list_labels {board_id}`,
//      `list_priorities {board_id}`, `list_notifications {after}`, `get_timer {}`), servis par les
//      routes de travail partagées (`backend/src/routes/api/work/workRoutes.js`, montées sous
//      `/api/mcp` et `/api/ext`). Ce code n'était pas lisible.
//
// Règle du cahier (« Intégration avec Orqea ») : le Pod lit les routes de travail partagées sous
// `/api/mcp`, qui admettront la portée `pod`. `GET /api` NE LISTE AUCUNE route `/api/mcp` : leurs
// chemins restent donc « à confirmer contre workRoutes.js ». Pour chacune, `publicEquivalent` donne
// la route publique qui fait la même lecture d'après `GET /api` (référence de forme, jamais appelée
// par le Pod), et les normaliseurs de `@pod/tools` acceptent aussi la forme qu'elle documente.
//
// États :
//   « confirmée par GET /api »          chemin et méthode lus dans `GET /api` ;
//   « à confirmer contre workRoutes.js » route supposée exister sous `/api/mcp`, absente de `GET /api` ;
//   « à créer dans Orqea »              aucune route connue ne fait cette lecture pour le Pod.
//
// Règles :
//   - Aucune autre route n'est appelée par le Pod : le client refuse toute clé hors catalogue.
//   - Les outils n'ont accès qu'aux routes `tool: true` (lecture GET seulement, aucune écriture).
//   - Deux exceptions, chacune donnée seulement à l'outil qui la déclare, et justifiée par le cahier
//     de l'agent : `workspaceWrite` (copie de travail jetable d'un run, côté Orqea) et
//     `delegatedWrite` (écriture sans clic, sous délégation SEC-14).
//   - Jamais `orqea_api` (passe-plat) ni requête HTTP libre (SEC-04).
// ─────────────────────────────────────────────────────────────────────────────────────────────

export type HttpMethod = "GET" | "POST";

export type OrqeaRouteStatus = "confirmée par GET /api" | "à confirmer contre workRoutes.js" | "à créer dans Orqea";

export interface OrqeaRoute {
  readonly method: HttpMethod;
  /** Chemin avec paramètres `:nom` (valeurs validées et encodées par le client). */
  readonly path: string;
  /** Paramètres de requête admis (les autres sont refusés). */
  readonly query: readonly string[];
  /** Route lisible par un outil (GET uniquement). */
  readonly tool: boolean;
  /**
   * Écriture qu'un outil de niveau `delegated` peut faire SANS confirmation, sous délégation (SEC-14).
   * POST seulement, `tool: false`. Absent = interdit. Chaque route ainsi marquée doit être justifiée
   * par le cahier de l'agent qui l'utilise.
   */
  readonly delegatedWrite?: true;
  /**
   * Route de service, appelée par la passerelle seule avec le secret du Pod auprès d'Orqea
   * (`ORQEA_POD_SERVICE_SECRET`), jamais avec un jeton d'utilisateur (`OrqeaClient.serviceRequest`).
   * `tool: false`, jamais `delegatedWrite`.
   */
  readonly service?: true;
  /**
   * Écriture dans la copie de travail JETABLE d'un run d'agent, tenue par Orqea (Castor : ouvrir le
   * run, appliquer un patch, clore le run, enregistrer un brouillon de plan). Rien n'en sort sans une
   * proposition confirmée ou une écriture déléguée : ce n'est ni une écriture visible ni un clic.
   * POST seulement, `tool: false`, jamais avec `delegatedWrite`. Donnée seulement aux outils qui la
   * déclarent (`workspace: true` dans `defineTool`), en conversation comme en différé.
   */
  readonly workspaceWrite?: true;
  /** État de la route côté Orqea (voir l'en-tête). */
  readonly status: OrqeaRouteStatus;
  /** Route publique qui fait la même lecture d'après `GET /api` (référence de forme, jamais appelée). */
  readonly publicEquivalent?: string;
  readonly note: string;
}

const route = (r: OrqeaRoute): OrqeaRoute => Object.freeze(r);

export const ORQEA_ROUTES = Object.freeze({
  // ── Identité ─────────────────────────────────────────────────────────────────────────────
  me: route({
    method: "GET",
    path: "/api/user/me",
    query: [],
    tool: false,
    status: "confirmée par GET /api",
    note:
      "Validation du jeton pod par la passerelle. `GET /api` donne `user.me` = `GET /api/user/me` (Bearer) ; il n'existe pas de " +
      "`GET /api/me` (le cahier le nommait ainsi). Forme de la réponse non documentée : `parseIdentity` (passerelle) accepte " +
      "`{ id, username, … }` ou `{ user: { … } }`, la langue dans `language` ou `preferences.language`. À faire côté Orqea : " +
      "admettre la portée pod sur cette route (comme `ME_SCOPES` pour `/api/v1/me`).",
  }),

  // ── Lectures de travail (outils) ─────────────────────────────────────────────────────────
  listBoards: route({
    method: "GET",
    path: "/api/mcp/boards",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent: "GET /api/boards → { owned: [...], memberOf: [...] } ; GET /api/boards/:id → access: 'owner' | 'member'",
    note:
      "MCP list_boards. `GET /api` ne liste pas `/api/mcp/boards`. Le normaliseur accepte `{ boards }`, un tableau nu, et la " +
      "forme publique `{ owned, memberOf }` (rôle déduit de la partition). Attendu : boards owner/membre, drapeau de chiffrement, " +
      "aucun titre en clair pour un board chiffré.",
  }),
  listMyTasks: route({
    method: "GET",
    path: "/api/mcp/tasks",
    query: ["board_id"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent: "GET /api/calendar/user → cartes datées et non datées assignées à l'utilisateur (start_datetime, end_datetime)",
    note:
      "MCP list_my_tasks {board_id} : cartes ASSIGNÉES seulement. `all` n'est pas admis sur cette clé (le client le refuse) : " +
      "les cartes de tout un board passent par `listBoardTasks`. `GET /api` ne liste pas `/api/mcp/tasks`. Le normaliseur " +
      "accepte aussi la forme du calendrier (`dated` + `undated`, `end_datetime`).",
  }),
  listBoardTasks: route({
    method: "GET",
    path: "/api/mcp/tasks",
    query: ["board_id", "all"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent: "GET /api/calendar/board/:boardId → cartes datées et non datées d'un board ; GET /api/cards?list_id=<id>",
    note:
      "MCP list_my_tasks {all: true, board_id} : toutes les cartes d'UN board que l'utilisateur voit déjà dans l'interface " +
      "(owner ou membre ; 404 sinon). L'outil `list_board_tasks` envoie toujours `board_id` avec `all=true`, jamais `all` seul.",
  }),
  getTask: route({
    method: "GET",
    path: "/api/mcp/tasks/:taskId",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent:
      "GET /api/cards/:id (members, labels) ; GET /api/cards/:id/comments ; GET /api/cards/:id/checklist (items + { total, done })",
    note:
      "MCP get_task {card_id}. `GET /api` ne liste pas `/api/mcp/tasks/:id`. 404 si la carte est hors des droits (jamais 403). " +
      "Le normaliseur accepte `members`, une checklist en tableau ou en résumé `{ total, done }`.",
  }),
  searchTasks: route({
    method: "GET",
    path: "/api/mcp/search",
    query: ["q", "board_id", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/search?q=<query> → titres et descriptions des cartes des boards accessibles",
    note:
      "Pas d'outil MCP de recherche. Le service existe (`GET /api/search`, confirmé par GET /api, recherche globale : board à titre " +
      "chiffré exclu et compté) : à monter dans workRoutes sous `/api/mcp/search` avec la portée pod, filtré par les boards " +
      "accessibles AU MOMENT de la requête (SEC-07). `board_id` et `limit` sont des ajouts ; sans eux le Pod filtre et borne lui-même.",
  }),
  listLists: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/lists",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent: "GET /api/lists?board_id=<id>",
    note: "MCP list_lists {board_id}. `GET /api` ne liste pas `/api/mcp/boards/:id/lists`.",
  }),
  listLabels: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/labels",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent: "GET /api/boards/:boardId/labels → étiquettes avec `color` normalisée en #rrggbb",
    note: "MCP list_labels {board_id}. `GET /api` ne liste pas `/api/mcp/boards/:id/labels`.",
  }),
  listPriorities: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/priorities",
    query: [],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note: "MCP list_priorities {board_id}. `GET /api` ne liste AUCUNE route de priorités, publique ou /api/mcp.",
  }),
  listActivity: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/activity",
    query: ["since", "until", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/boards/:id/activities (limit, offset) ; GET /api/boards/:id/analytics/activity (limit)",
    note:
      "Pas d'outil MCP d'activité. Les routes publiques n'ont ni `since` ni `until` et rendent les événements bruts : la route " +
      "du Pod doit rendre des faits typés seulement (comme les fils d'accueil), JAMAIS `activities.details`. Le Pod filtre de " +
      "toute façon par liste blanche de types et de champs, et borne lui-même la période.",
  }),
  listNotifications: route({
    method: "GET",
    path: "/api/mcp/notifications",
    query: ["after", "limit"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    publicEquivalent: "GET /api/notifications (query : state, limit)",
    note: "MCP list_notifications {after}. `GET /api` ne liste pas `/api/mcp/notifications`.",
  }),
  getTimer: route({
    method: "GET",
    path: "/api/mcp/timer",
    query: ["task_id"],
    tool: true,
    status: "à confirmer contre workRoutes.js",
    note:
      "MCP get_timer {} (minuteur en cours). `GET /api` ne liste AUCUNE route Chrono. Le temps passé par carte (`task_id`) est " +
      "à créer : uniquement le temps du porteur du jeton (Chrono ne montre à chacun que son temps).",
  }),

  // ── Lectures de Maestro (outils de packages/tools/src/maestro ; contrat : agents/maestro/ORQEA_CONTRAT.md) ──
  // Ajoutées par la branche de Maestro. Les listes, étiquettes, priorités et le détail d'une carte
  // passent par les clés partagées ci-dessus (`listLists`, `listLabels`, `listPriorities`, `getTask`) ;
  // les membres par `listBoardMembers` (section d'Écho, partagée).
  getBoard: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/boards/:id → { board: { id, title, owner_id, … }, access: 'owner' | 'member' }",
    note:
      "Pas d'outil MCP de détail de board. À exposer sous /api/mcp avec la portée pod, en ajoutant le drapeau de chiffrement " +
      "(`encrypted` ou `encryption_enabled`) et sans aucun contenu en clair d'un board chiffré. 404 hors droits (jamais 403). " +
      "Maestro l'appelle en premier : hors droits ou chiffré, il s'arrête là (contrat de Maestro §1).",
  }),
  listListCards: route({
    method: "GET",
    path: "/api/mcp/cards",
    query: ["list_id"],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/cards?list_id=<id> → { cards: [{ id, list_id, title, position, members, labels, … }] }",
    note:
      "Repli de `listBoardCards` tant qu'elle n'existe pas : cartes d'UNE liste, lues liste par liste (1000 cartes au plus). " +
      "À exposer sous /api/mcp, portée pod, sans description longue ; 404 si la liste est hors droits (contrat de Maestro §1).",
  }),
  listBoardCards: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/tasks",
    query: ["cursor", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "aucune (GET /api/calendar/board/:boardId rend les cartes sans leurs ids de responsables ni d'étiquettes)",
    note:
      "Cartes d'un board AVEC les ids dont un plan a besoin (list_id, position, assignee_ids, label_ids, priority_id, " +
      "complexity, dates, checklist { total, done }, done), sans description longue, paginées (`limit` 1 à 200, `next_cursor`). " +
      "Alternative : enrichir `listBoardTasks`. Format exact : contrat de Maestro §2.",
  }),
  getBoardWorkload: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/workload",
    query: ["horizon_days"],
    tool: true,
    status: "à créer dans Orqea",
    note:
      "Charge par membre d'un board : agrégats seulement (cartes ouvertes, échéance proche, en retard, total Chrono du membre " +
      "sur le board), jamais un détail par carte ou par jour. Sans elle, `get_workload` estime depuis les cartes, sans Chrono. " +
      "Format exact : contrat de Maestro §3.",
  }),
  listBoardRules: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/rules",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/boards/:boardId/rules → { rules, canEdit }",
    note: "Règles d'un board (#407) et `canEdit` (vrai pour le propriétaire seul). À exposer sous /api/mcp, portée pod ; 404 hors droits.",
  }),
  getRulesCatalog: route({
    method: "GET",
    path: "/api/mcp/rules/catalog",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/rules/catalog → déclencheurs, conditions, actions, limites, complexités",
    note: "À exposer sous /api/mcp, portée pod. Absente ou illisible : Maestro valide sur sa copie du 2026-12-10 et le signale.",
  }),

  // ── Écho (comptes rendus) ────────────────────────────────────────────────────────────────
  activityFacts: route({
    method: "GET",
    path: "/api/mcp/activity-facts",
    query: ["boardId", "from", "to", "timezone"],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "aucun : GET /api/boards/:id/activities rend l'activité brute (details en texte libre), ni comptée ni bornée",
    note:
      "Outil collect_activity (Écho). Contrat : docs/agents/echo-orqea-contract.md ; implémentation de référence : " +
      "evals/support/activityFacts.ts. Faits typés, comptés et datés, jamais `activities.details` ni corps de commentaire ; " +
      "board hors droits = 404 ; boards chiffrés jamais lus, comptés ; 300 faits au plus, puis regroupement par liste.",
  }),
  listBoardMembers: route({
    method: "GET",
    path: "/api/mcp/boards/:boardId/members",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/boards/:id/members → { members: [{ id, username, role }] }",
    note:
      "Outils propose_email_members (Écho V2) et list_members (Maestro) : membres du board par id et nom affiché, " +
      "propriétaire compris, JAMAIS d'adresse (Maestro la retire de toute façon et renomme un nom d'utilisateur qui " +
      "ressemble à une adresse). 404 si le board est hors des droits. À remplacer par une route existante si Orqea en a déjà une.",
  }),

  // ── Écho V3 : dépôt du rapport programmé (écritures déléguées, SEC-14) ───────────────────
  // Justification (docs/agents/echo.md, « Fonctionnalités par version », V3) : « le rapport est
  // déposé (carte ou notification), jamais envoyé hors d'Orqea sans confirmation ». Ce sont les deux
  // seules formes de dépôt ; contrat : docs/agents/echo-orqea-contract.md.
  depositReportCard: route({
    method: "POST",
    path: "/api/mcp/boards/:boardId/report-cards",
    query: [],
    tool: false,
    delegatedWrite: true,
    status: "à créer dans Orqea",
    publicEquivalent: "POST /api/cards (création de carte générique, avec confirmation) : non marquée delegatedWrite à dessein",
    note:
      "Outil deposit_report_card (Écho V3, niveau delegated). Crée UNE carte « Compte rendu » dans la liste `listId` du board, " +
      "texte en description ; corps fermé { listId, title, description, idempotencyKey }. Jeton de la délégation : 404 si le board " +
      "ou la liste est hors des droits de l'auteur ou hors de la délégation ; board chiffré refusé ; même `idempotencyKey` = " +
      "aucune nouvelle carte (200 avec la carte existante). Jamais de destinataire, de lien ni d'envoi hors d'Orqea.",
  }),
  notifyAuthor: route({
    method: "POST",
    path: "/api/mcp/boards/:boardId/report-notifications",
    query: [],
    tool: false,
    delegatedWrite: true,
    status: "à créer dans Orqea",
    note:
      "Outil notify_author (Écho V3, niveau delegated). Notification Orqea (dans l'application) au SEUL porteur du jeton, " +
      "c'est-à-dire l'auteur du rapport programmé : aucun destinataire en paramètre. Corps fermé { title, text, unverified, " +
      "idempotencyKey } ; `unverified: true` = rapport retenu par le vérificateur, à relire. 404 si le board est hors des droits " +
      "ou de la délégation ; board chiffré refusé ; même `idempotencyKey` = aucune nouvelle notification. Jamais de courriel à un tiers.",
  }),

  // ── Tamis (agents/tamis) : rattrapage et écritures déléguées d'apply_triage ──────────────
  listListTasks: route({
    method: "GET",
    path: "/api/mcp/lists/:listId/tasks",
    query: ["created_after", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    publicEquivalent: "GET /api/cards?list_id=<id> (cartes d'une liste, sans filtre de date)",
    note:
      "Tamis seulement, lu par son pipeline (aucun outil ne l'expose au modèle) : rattrapage horaire des cartes arrivées " +
      "dans la liste surveillée pendant une panne de la file sortante. Lisible par le lecteur des outils (`tool: true`) " +
      "parce que l'exécuteur différé ne donne à un agent que ce lecteur (`DeferredRunInput.orqea`). `created_after` (ISO) " +
      "et `limit` (≤ 200) ; chaque carte avec `revision`, `source` et `created_by` (voir agents/tamis/ORQEA_CONTRAT.md). " +
      "404 si la liste est hors des droits ou, avec un jeton délégué, hors des boards de la délégation.",
  }),
  addTaskLabel: route({
    method: "POST",
    path: "/api/mcp/tasks/:taskId/labels",
    query: [],
    tool: false,
    delegatedWrite: true,
    status: "à créer dans Orqea",
    publicEquivalent: "POST /api/cards/:id/labels { label_id }",
    note:
      "Écriture déléguée d'`apply_triage` (Tamis V2). Justification : cahier docs/agents/tamis.md, « V2 — Tri automatique " +
      "délégué » (l'utilisateur coche « étiqueter ») et « apply_triage est le seul outil d'écriture sans clic du Pod ». Corps " +
      "`{ label_id, expected_revision }` ; 409 si la révision a changé ; 404 si l'étiquette n'est pas du board de la carte.",
  }),
  setTaskPriority: route({
    method: "POST",
    path: "/api/mcp/tasks/:taskId/priority",
    query: [],
    tool: false,
    delegatedWrite: true,
    status: "à créer dans Orqea",
    publicEquivalent: "POST /api/cards/bulk { operations: [{ type: 'priority.set', priority_id }] }",
    note:
      "Écriture déléguée d'`apply_triage` (Tamis V2, geste « prioriser » du cahier docs/agents/tamis.md). Corps " +
      "`{ priority_id, expected_revision }` ; 409 si la révision a changé ; 404 si la priorité n'est pas du board.",
  }),
  moveTask: route({
    method: "POST",
    path: "/api/mcp/tasks/:taskId/move",
    query: [],
    tool: false,
    delegatedWrite: true,
    status: "à créer dans Orqea",
    publicEquivalent: "POST /api/cards/bulk { operations: [{ type: 'move', list_id, placement }] }",
    note:
      "Écriture déléguée d'`apply_triage` (Tamis V2, geste « déplacer dans le même board » du cahier docs/agents/tamis.md). " +
      "Corps `{ list_id, expected_revision }` ; 409 si la révision a changé ; 404 si la liste n'est pas du board de la carte.",
  }),

  // ── Castor (agent développeur) ───────────────────────────────────────────────────────────
  // Contrat : docs/agents/castor-contrat-orqea.md (R2 à R12, F3). Orqea garde la copie de travail du
  // run, le jeton GitHub, les chemins protégés et l'ouverture de la PR ; le Pod n'appelle que ces routes.
  castorTaskContext: route({
    method: "GET",
    path: "/api/mcp/castor/tasks/:taskId/context",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    note:
      "R12, outil get_code_context. Ce que Castor lit en plus de get_task : prompt IA, dépôt lié (nom, branche par défaut, " +
      "jamais de jeton ni d'URL avec identifiants), consignes empilées (agents/agentBrief.js) et dernier plan de Castor de " +
      "l'utilisateur sur la carte. 404 hors des droits ; 409 ENCRYPTED_BOARD sur un board chiffré.",
  }),
  castorOpenRun: route({
    method: "POST",
    path: "/api/mcp/castor/runs",
    query: [],
    tool: false,
    workspaceWrite: true,
    status: "à créer dans Orqea",
    note:
      "R2, outil open_run : ouvre (ou reprend) le run de Castor sur une carte, épinglé au commit lu (ou à celui du plan validé, " +
      "ou à celui du run de CI en mode ci_fix), sur une branche agent/* choisie par Orqea. Copie de travail jetable.",
  }),
  castorGetRun: route({
    method: "GET",
    path: "/api/mcp/castor/runs/:runId",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    note: "R3 : état du run (mode, statut, issue, branche, commit lu, run de CI). 404 si le run n'est pas à l'utilisateur.",
  }),
  castorTree: route({
    method: "GET",
    path: "/api/mcp/castor/runs/:runId/tree",
    query: ["path", "depth"],
    tool: true,
    status: "à créer dans Orqea",
    note: "R4, outil list_tree : arbre de la copie de travail du run (1 000 entrées au plus).",
  }),
  castorReadFile: route({
    method: "GET",
    path: "/api/mcp/castor/runs/:runId/file",
    query: ["path", "startLine", "endLine"],
    tool: true,
    status: "à créer dans Orqea",
    note: "R5, outil read_file : 2 000 lignes au plus ; 422 PROTECTED_PATH pour un fichier de secrets, jamais rendu.",
  }),
  castorSearch: route({
    method: "GET",
    path: "/api/mcp/castor/runs/:runId/search",
    query: ["q", "path", "limit"],
    tool: true,
    status: "à créer dans Orqea",
    note: "R6, outil search_repo : recherche littérale ; les fichiers de secrets sont exclus.",
  }),
  castorApplyPatch: route({
    method: "POST",
    path: "/api/mcp/castor/runs/:runId/patches",
    query: [],
    tool: false,
    workspaceWrite: true,
    status: "à créer dans Orqea",
    note:
      "R7, outil apply_patch : un fichier par diff, dans la copie de travail du run seulement. Orqea revérifie les chemins " +
      "protégés (422 PROTECTED_PATH) et, en ci_fix, les fichiers des échecs de niveau 1 (422 OUT_OF_SCOPE).",
  }),
  castorDiff: route({
    method: "GET",
    path: "/api/mcp/castor/runs/:runId/diff",
    query: [],
    tool: true,
    status: "à créer dans Orqea",
    note: "R8 : diff du run et son empreinte, revérifiée par F1 et F3 (ce qui est montré est ce qui part).",
  }),
  castorFinishRun: route({
    method: "POST",
    path: "/api/mcp/castor/runs/:runId/finish",
    query: [],
    tool: false,
    workspaceWrite: true,
    status: "à créer dans Orqea",
    note: "R9, outil finish_run : clôt le run et enregistre son issue (agent_run_outcomes).",
  }),
  castorSavePlan: route({
    method: "POST",
    path: "/api/mcp/castor/runs/:runId/plan",
    query: [],
    tool: false,
    workspaceWrite: true,
    status: "à créer dans Orqea",
    note: "R10, outil propose_code_plan (V2) : brouillon de plan sur le run, rien n'est publié sur la carte avant F2.",
  }),
  castorCiRun: route({
    method: "GET",
    path: "/api/mcp/castor/ci-runs/:ciRunId",
    query: ["taskId"],
    tool: true,
    status: "à créer dans Orqea",
    note: "R11, outil get_ci_run (V3) : run de CI analysé par les parseurs d'Orqea, rendu seulement pour sa carte (404 sinon).",
  }),
  castorPushCiFix: route({
    method: "POST",
    path: "/api/agent-runs/:runId/push-ci-fix",
    query: [],
    tool: false,
    delegatedWrite: true,
    status: "à créer dans Orqea",
    note:
      "F3, outil push_ci_fix (V3, niveau delegated) : pousse le commit de correction de CI de niveau 1 sur la branche agent/* " +
      "du run, sans clic, sous une délégation qui nomme push_ci_fix dans writesWithoutConfirmation (cahier de Castor, " +
      "« CI poussée seule »). Orqea revérifie la délégation (dépôt, motif de branche), le diff et la branche.",
  }),

  // ── Quota et source du modèle (passerelle seulement) ─────────────────────────────────────
  consumeAiExecution: route({
    method: "POST",
    path: "/api/pod/ai-executions",
    query: [],
    tool: false,
    status: "à créer dans Orqea",
    note:
      "Décompte d'une exécution sur le quota IA du plan (`requireAiExecution`). `GET /api` dit de `POST /api/assistant/chat` : " +
      "« plan feature aiAgents + monthly run quota » ; cette route doit appliquer exactement la même règle. 200/204 = accordé ; " +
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

  // ── Exécutions différées (passerelle seulement, secret de service du Pod, SEC-14) ───────────
  redeemDelegation: route({
    method: "POST",
    path: "/api/pod/delegations/:delegationId/token",
    query: [],
    tool: false,
    service: true,
    status: "à créer dans Orqea",
    note:
      "Exécuteur différé : pour un `POST /agents/:agentId/runs` reçu, la passerelle obtient d'Orqea la délégation et un jeton " +
      "`pod` lié à elle (15 min). Secret `ORQEA_POD_SERVICE_SECRET` en Bearer, corps `{ agentId }`. 200 `{ token, delegation: { id, " +
      "agentId, boardIds, listId?, tools, writesWithoutConfirmation, options? } }` ; 404 délégation inconnue ou d'un autre agent ; " +
      "410 `DELEGATION_REVOKED` ou `DELEGATION_EXPIRED`. L'identité se lit ensuite par `GET /api/user/me` avec ce jeton (SEC-01).",
  }),
  stopDelegation: route({
    method: "POST",
    path: "/api/pod/delegations/:delegationId/stop",
    query: [],
    tool: false,
    service: true,
    status: "à créer dans Orqea",
    note:
      "Exécuteur différé : le Pod signale qu'il ne doit plus être déclenché pour cette délégation (révoquée, accès au board perdu, " +
      "réglage refusé par l'agent). Corps `{ agentId, reason }` (code court, jamais de contenu) ; 204. Orqea arrête la programmation " +
      "ou l'écoute d'événements et prévient l'utilisateur ; le Pod ne révoque jamais une délégation lui-même.",
  }),
});

export type OrqeaRouteKey = keyof typeof ORQEA_ROUTES;

/** Routes qu'un outil peut lire (GET, `tool: true`). */
export type ToolRouteKey =
  | "listBoards"
  | "listMyTasks"
  | "listBoardTasks"
  | "getTask"
  | "searchTasks"
  | "listLists"
  | "listLabels"
  | "listPriorities"
  | "listActivity"
  | "listNotifications"
  | "getTimer"
  | "activityFacts"
  | "listBoardMembers"
  | "castorTaskContext"
  | "castorGetRun"
  | "castorTree"
  | "castorReadFile"
  | "castorSearch"
  | "castorDiff"
  | "castorCiRun"
  | "listListTasks"
  // Lectures de Maestro (`listBoardMembers` est partagée avec Écho, plus haut).
  | "getBoard"
  | "listListCards"
  | "listBoardCards"
  | "getBoardWorkload"
  | "listBoardRules"
  | "getRulesCatalog";

/** Routes de la copie de travail d'un run (POST, `workspaceWrite: true`). */
export const WORKSPACE_ROUTE_KEYS: readonly OrqeaRouteKey[] = Object.freeze(
  (Object.keys(ORQEA_ROUTES) as OrqeaRouteKey[]).filter((k) => (ORQEA_ROUTES[k] as OrqeaRoute).workspaceWrite === true),
);

export const TOOL_ROUTE_KEYS: readonly ToolRouteKey[] = Object.freeze(
  (Object.keys(ORQEA_ROUTES) as OrqeaRouteKey[]).filter(
    (k): k is ToolRouteKey => ORQEA_ROUTES[k].tool && ORQEA_ROUTES[k].method === "GET",
  ),
);
