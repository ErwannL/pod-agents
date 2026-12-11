# Tamis — ce qu'Orqea doit fournir

Ce contrat liste ce que Tamis attend d'Orqea, côté backend et côté front. Les routes du Pod sont celles du **catalogue du socle** (`packages/core/src/orqea/routes.ts`, avec leur statut : « confirmée par GET /api », « à confirmer contre workRoutes.js », « à créer dans Orqea ») ; Tamis n'en appelle aucune autre. L'Orqea simulé (`test/simulation/orqea-simule.ts`), servi comme `fetch` au vrai client Orqea du socle, reproduit ce contrat, et tous les tests s'appuient dessus : chaque point ci-dessous reste **à confirmer** contre le code d'Orqea (`routes/api/work/workRoutes.js`, `relais/eventCatalog.js`).

Conventions : JSON en snake_case, ids entiers côté Orqea (texte dans le contexte du socle), dates ISO 8601 UTC. Hors des droits, Orqea répond **404**, jamais 403 (SEC-05).

## 1. Déclencheur : `card.created` vers `POST /agents/tamis/runs`

Quand une carte est créée dans une liste surveillée par une délégation Tamis active, Orqea émet l'événement par sa file sortante : `emitEvent("card.created", …)` écrit dans `relais_outbox`, et le relais livre au Pod, avec réessais et livraison unique.

- Ajouter `card.created` à `relais/eventCatalog.js`, avec la charge utile ci-dessous.
- Appel : `POST /agents/tamis/runs` de la passerelle du socle, authentifié par le **secret de service** `POD_RUNS_SECRET` (jamais le jeton admin). Corps validé par le socle (`runEventSchema`, objet strict) ; l'exécuteur différé de la passerelle écarte un événement d'un board hors de la délégation ou d'une autre liste que `listId`, puis Tamis le revalide (`versEvenementCarte`) et relit la carte avec le jeton délégué.

```json
{
  "trigger": "event",
  "delegationId": "del_42",
  "idempotencyKey": "card.created:4001:1",
  "event": {
    "type": "card.created",
    "boardId": "10",
    "listId": "100",
    "cardId": "4001",
    "revision": 1,
    "actor": "1",
    "source": "form"
  }
}
```

| Champ | Attendu |
| --- | --- |
| `idempotencyKey` | **`card.created:<cardId>:<revision>`** (ex. `card.created:4001:1`), la même à chaque réessai du relais pour le même événement. Format du socle : `^[A-Za-z0-9_.:-]{8,128}$`. Une clé déjà acceptée est refusée par la passerelle (409 `DUPLICATE_RUN`) pendant 7 jours : le relais doit la tenir pour **livrée**, pas réessayer. Une autre clé pour la même carte et la même révision ne trie pas deux fois (garantie interne de Tamis), mais coûte une exécution : la clé doit donc être stable. |
| `revision` | **Requis par Tamis** (optionnel dans le socle). Compteur de version de la carte, incrémenté à chaque écriture. Sert à l'idempotence (`carte + révision`) et à `expected_revision`. |
| `actor` | Id Orqea de l'utilisateur à l'origine, s'il y en a un (jamais un nom). |
| `source` | **Requis par Tamis**. `form`, `poche`, `bug_report`, `vigie`, `extension`, `mcp`, `manual`, `rule`, `agent`… Tamis ne trie par défaut que les six premières, et jamais `rule` ni `agent`. |

Pas de boucle : l'événement du socle ne porte ni le type d'auteur ni la chaîne causale. Orqea doit donc donner `source: "agent"` à toute écriture d'agent, et `source: "rule"` à toute carte créée par une règle de board (#407), même déclenchée par Tamis. La chaîne causale reste lue dans `created_by.via` de la carte, au rattrapage (§ 3).

Seul `card.created` déclenche. Les autres événements sont inutiles à Tamis : Orqea peut ne pas les lui envoyer.

Réponses de la passerelle : 202 `{ "runId" }` (accepté, exécuté en arrière-plan), 409 `DUPLICATE_RUN` (déjà accepté : livré), 503 `DEFERRED_BUSY` ou `AGENT_DISABLED` (réessayer plus tard), 400 `INVALID_REQUEST` (corps hors contrat : ne pas réessayer).

## 1 bis. Lot horaire : `schedule`, une fois par heure et par délégation active

Une fois par heure, **pour chaque délégation Tamis active**, Orqea appelle le même point :

```json
{ "trigger": "schedule", "delegationId": "del_42", "idempotencyKey": "schedule:del_42:2026-12-10T09" }
```

- Clé : **`schedule:<delegationId>:<heure UTC AAAA-MM-JJTHH>`** : un seul lot par délégation et par heure, même si le planificateur d'Orqea tourne sur plusieurs instances ou rejoue une heure.
- Le lot reprend la file d'attente de la délégation (plafond, quota, indisponibilité), rattrape les cartes dont l'événement n'est jamais arrivé (50 au plus) et envoie le résumé quotidien. Il tient dans 5 min et 400 000 jetons ; le reste attend l'heure suivante.
- Avant le lot, l'exécuteur relit chaque board de la délégation (`listLists`, 20 au plus), boards de routage compris : un board perdu arrête la délégation (§ 2).

## 2. Délégation et jeton délégué

La délégation se crée dans les **réglages de la liste** (« Trier avec Tamis »), par un utilisateur qui a accès au board. À chaque exécution, l'exécuteur différé de la passerelle la demande à Orqea avec le **secret du Pod** (`ORQEA_POD_SERVICE_SECRET`), avec un **jeton `pod` délégué** (portée `pod`, lié à la délégation, courte durée) :

`POST /api/pod/delegations/:delegationId/token`, corps `{ "agentId": "tamis" }` → 200 :

```json
{
  "token": "<jeton pod délégué>",
  "delegation": {
    "id": "del_42",
    "userId": "1",
    "agentId": "tamis",
    "boardIds": ["10", "11", "30"],
    "listId": "100",
    "tools": ["propose_triage", "apply_triage", "propose_merge", "propose_move_board"],
    "writesWithoutConfirmation": ["apply_triage"],
    "options": {
      "tamis.gestes": "label,priority,move_same_board",
      "tamis.cree_le": "2026-12-01T08:00:00Z",
      "tamis.trier_manuelles": false,
      "tamis.passer_essai": false,
      "tamis.resume_quotidien": true,
      "tamis.fuseau": "Europe/Paris"
    }
  }
}
```

404 si la délégation n'existe pas ou n'est pas à cet agent ; 410 `DELEGATION_REVOKED` ou `DELEGATION_EXPIRED` si elle est tombée (l'exécution s'arrête sans rien lire).

- `boardIds[0]` est le board de la liste surveillée ; les suivants sont les boards vers lesquels Tamis peut **proposer** un changement de board (V3). Tamis n'y lit que les listes, jamais les cartes.
- `writesWithoutConfirmation` ne contient **que des noms d'outils** (la passerelle refuse toute la délégation sinon) : vide = V1 (suggestions seules) ; `["apply_triage"]` dès qu'un geste est coché (V2).
- **Gestes cochés** : dans `options["tamis.gestes"]`, séparés par des virgules, parmi `label`, `priority`, `move_same_board`. Un geste absent n'est jamais appliqué sans clic.
- **Date de création** : dans `options["tamis.cree_le"]` (ISO 8601). Elle démarre la période d'essai de 7 jours et borne le rattrapage. La passerelle ne garde pas un champ `createdAt` de la délégation (attendu du socle, `agents/tamis/src/socle.ts`).
- `options` : 32 réglages au plus, clés `^[a-z][a-z0-9_.-]{0,63}$`, valeurs texte (200 caractères au plus), nombre ou booléen.
- `userId` : l'auteur de la délégation ; la passerelle le compare à l'identité lue avec le jeton.
- La délégation **tombe** quand l'utilisateur perd l'accès au board ; révoquée, son jeton est refusé (401 `TOKEN_REVOKED`).
- Un board chiffré ne peut pas recevoir de délégation Tamis : Orqea masque la case, et le Pod refuse de toute façon (`GET /agents/tamis/boards/:boardId/activable`).

Autres routes dont l'exécuteur a besoin, communes aux agents différés :

| Route | Jeton | Attendu |
| --- | --- | --- |
| `POST /api/pod/delegations/:delegationId/stop` `{ "agentId", "reason" }` | secret du Pod | 204. Orqea **arrête de déclencher Tamis** pour cette délégation et prévient l'utilisateur. Raisons venant de Tamis : `delegation_revoked`, `board_access_lost`, `board_chiffre`, `delegation_invalide` (réglages illisibles, `propose_triage` absent des outils, pas de liste). |
| `GET /api/user/me` | délégué | Identité du propriétaire : `{ "id", "username", "locale", "timezone", "plan" }`. |
| `POST /api/pod/ai-executions` `{ "agent", "trigger" }` | délégué | Quota IA du plan du **propriétaire de la délégation**, décompté au premier appel du modèle de chaque exécution : 204, ou 402 `AI_QUOTA_EXCEEDED` quand il est épuisé (Tamis suspend le tri, met les cartes en attente et prévient le propriétaire ; le lot horaire réessaie). Un lot horaire compte **une** exécution, quel que soit le nombre de cartes. |

## 3. Lectures (jeton `pod`, routes `/api/mcp` du catalogue)

| Route du catalogue | Réponse attendue par Tamis |
| --- | --- |
| `listBoards` `GET /api/mcp/boards` | `{ "boards": [{ "id", "title", "encrypted", "role" }] }` ; `title: null` et `encrypted: true` pour un board chiffré ; seulement les boards de la délégation avec un jeton délégué. |
| `getTask` `GET /api/mcp/tasks/:taskId` | `{ "task": { "id", "board_id", "list_id", "title", "description", "label_ids", "priority_id", "revision", "source", "created_at", "archived", "created_by": { "type", "user_id", "agent_id", "via" } } }` ; 404 hors droits. |
| `listLists` `GET /api/mcp/boards/:boardId/lists` | `{ "lists": [{ "id", "board_id", "title", "position" }] }` |
| `listLabels` `GET /api/mcp/boards/:boardId/labels` | `{ "labels": [{ "id", "board_id", "title" }] }` |
| `listPriorities` `GET /api/mcp/boards/:boardId/priorities` | `{ "priorities": [{ "id", "board_id", "title", "rank" }] }` |
| `searchTasks` `GET /api/mcp/search?q=&board_id=&limit=` | `{ "tasks": [{ "id", "board_id", "list_id", "title" }] }`. Le filtre `board_id` doit être appliqué **dans la requête SQL**, pas après (SEC-07). Le Pod rejette quand même tout résultat d'un autre board. |
| `listListTasks` `GET /api/mcp/lists/:listId/tasks?created_after=&limit=` (**ajoutée au catalogue pour Tamis, à créer**) | `{ "tasks": [...] }`, mêmes champs que `getTask`, triées par `created_at` puis `id` croissants, archivées exclues, `limit` ≤ 200. Sert au rattrapage horaire ; **doit accepter le jeton délégué** (route lue par le lecteur des outils, le seul que l'exécuteur donne à un agent) et ne servir que la liste d'un board de la délégation. |

Champs dont Tamis a besoin et que les outils partagés du socle ne rendent pas : `revision`, `label_ids`, `priority_id`, `source`, `created_at`, `archived`, `created_by`. Les lectures acceptent un jeton délégué et n'exposent que les boards de la délégation. `listBoards` est la seule lecture de Tamis sans board : il n'en garde que les boards de la délégation.

## 4. Écritures déléguées (V2, jeton délégué, sans clic)

Routes POST du catalogue marquées `delegatedWrite: true`, **ajoutées pour Tamis, à créer dans Orqea** :

| Geste | Route du catalogue | Corps |
| --- | --- | --- |
| `label` | `addTaskLabel` `POST /api/mcp/tasks/:taskId/labels` | `{ "label_id", "expected_revision" }` |
| `priority` | `setTaskPriority` `POST /api/mcp/tasks/:taskId/priority` | `{ "priority_id", "expected_revision" }` |
| `move_same_board` | `moveTask` `POST /api/mcp/tasks/:taskId/move` | `{ "list_id", "expected_revision" }` |

Orqea doit, **côté serveur** :

- refuser (404) un jeton délégué sur toute autre route d'écriture, et tout geste absent de la délégation ;
- refuser (404) une étiquette, une priorité ou une liste d'un autre board ;
- honorer `expected_revision` : 409 si la carte a changé (Tamis s'arrête au premier conflit), 422 s'il manque ; réponse `{ "task": { "id", "revision" } }` avec la nouvelle révision ;
- inscrire l'écriture dans l'activité de la carte avec l'agent comme **auteur délégué** : « Tamis, pour Paul » (SEC-15) ;
- émettre l'événement de cette écriture avec `source: "agent"`, et propager la chaîne causale (`created_by.via: ["tamis"]`, `source: "rule"`) à tout ce qu'une règle de board déclenche ensuite.

## 5. Routes du front (session de l'utilisateur)

Sur « Accepter », le front exécute **les propositions** de la suggestion (`Proposal` de `@pod/proposals`, une par appel, `call: { method, path, body }`) avec la session de l'utilisateur, puis note la décision. Une proposition expire à `expiresAt` (7 jours). Opérations possibles, et elles seules (`OPERATIONS_TAMIS`) :

| Opération | Appel | Usage |
| --- | --- | --- |
| `card.add_labels` | `POST /api/cards/bulk` `{ "card_ids": [id], "operations": [{ "type": "labels.add", "label_ids" }] }` | ajouter des étiquettes |
| `card.set_priority` | `POST /api/cards/bulk` `{ "card_ids": [id], "operations": [{ "type": "priority.set", "priority_id" }] }` | poser une priorité |
| `card.move` | `POST /api/cards/bulk` `{ "card_ids": [id], "operations": [{ "type": "move", "list_id", "placement": "top" }] }` | ranger dans le board |
| `card.comment` | `POST /api/cards/:id/comments` `{ "content" }` | informations manquantes, fusion par commentaires |
| `card.move_board` | `PUT /api/cards/:id` `{ "list_id" }` | changement de board |
| `card.undo_triage` | `POST /api/cards/bulk` `{ "card_ids": [id], "operations": [labels.remove, priority.set, move…] }` | annuler un tri appliqué, en une transaction |

`/api/cards/bulk` et `PUT /api/cards/:id` figurent dans la documentation de l'API d'Orqea. Ces routes refusent un jeton délégué : seul l'utilisateur les appelle. **À confirmer** : `PUT /api/cards/:id` avec `list_id` exige, selon la documentation, une liste d'un board **dont l'utilisateur est propriétaire** ; un changement vers un board dont il n'est que membre échouerait, et ce qui arrive aux étiquettes et à la priorité d'une carte qui change de board n'est pas documenté (la simulation les retire).

## 6. Interface dans Orqea

Routes propres à Tamis, relatives à `/agents/tamis`, appelées avec le jeton `pod` de l'utilisateur connecté (404 pour qui ne voit pas la liste ou la carte). Le point d'extension qui les monte manque encore au socle (`AgentHooks.routes` dans `src/socle.ts`).

| Écran | Route |
| --- | --- |
| Bandeau de la carte « Tamis suggère… Accepter / Ignorer » | `GET /cartes/:cardId/suggestions` puis `POST /suggestions/:suggestionId/decision` `{ "decision": "acceptee" \| "ignoree" }` |
| « Rangé par Tamis · Annuler » (7 jours) | `GET /tris/:triId/annulation` (rend `proposition`, la proposition d'annulation à exécuter par le front) puis `POST /tris/:triId/annulation` pour la noter ; 410 après 7 jours |
| Réglages de la liste : journal des tris | `GET /boards/:boardId/listes/:listId/journal` |
| Réglages de la liste : résumé du jour | `GET /boards/:boardId/listes/:listId/resume` |
| Réglages de la liste : état (essai, taux d'accord, suspension) | `GET /boards/:boardId/listes/:listId/etat` |
| Case « Trier avec Tamis » (masquée sur un board chiffré) | `GET /boards/:boardId/activable` |

Réglages de la liste « Trier avec Tamis » :

- cases des gestes délégués : étiqueter, prioriser, déplacer dans le même board (aucune cochée = V1) ;
- boards vers lesquels Tamis peut proposer un changement (parmi ceux auxquels l'utilisateur a accès, non chiffrés) ;
- options : trier aussi les cartes créées à la main, passer la période d'essai, résumé quotidien, fuseau ;
- journal des tris.

Le bandeau affiche la raison en **texte brut** (SEC-10) et les libellés construits par le code ; il n'affiche aucun lien. L'activité de la carte montre « Tamis, pour Paul » pour chaque geste délégué.

## 7. Notifications et données personnelles

- Notifications (notifieur attendu du socle) : résumé quotidien facultatif ; alerte avec incident Vigie quand le quota du propriétaire est épuisé, puis à la reprise. Tant que le socle n'a pas de notifieur, ces notifications sont journalisées par le Pod, pas transmises.
- Effacement : le chemin unique d'Orqea (`privacy/accountErasure.js`) appelle `DELETE /users/:id/data` du Pod, qui efface suggestions, journal et état des délégations de l'utilisateur (`eraseUserData`).
- Conservation : 90 jours, purge quotidienne (`purge`).

## 8. À confirmer côté Orqea

- [ ] `card.created` dans `relais/eventCatalog.js`, avec `revision` et `source` toujours remplis, livré avec la clé `card.created:<cardId>:<revision>` ; 409 `DUPLICATE_RUN` tenu pour livré.
- [ ] Planificateur : `schedule` une fois par heure et par délégation Tamis active, clé `schedule:<delegationId>:<heure UTC>`.
- [ ] `source: "agent"` pour les écritures d'agent, `source: "rule"` pour les cartes des règles de board, et `created_by.via` propagé par les règles (#407).
- [ ] Délégations avec `boardIds`, `listId`, `writesWithoutConfirmation: ["apply_triage"]` dès qu'un geste est coché, gestes dans `options["tamis.gestes"]`, date dans `options["tamis.cree_le"]`, autres réglages dans `options` ; chute à la perte d'accès.
- [ ] Routes de service `POST /api/pod/delegations/:id/token` (jeton délégué + délégation) et `/stop` (arrêt de la programmation, utilisateur prévenu), avec le secret du Pod.
- [ ] `GET /api/user/me` et `POST /api/pod/ai-executions` (402 `AI_QUOTA_EXCEEDED`) avec le jeton délégué.
- [ ] Routes du catalogue « à confirmer » (`listBoards`, `getTask`, vocabulaire) avec les champs du § 3 ; « à créer » : `searchTasks` filtré par `board_id` en SQL, `listListTasks` avec le jeton délégué.
- [ ] Écritures déléguées `addTaskLabel`, `setTaskPriority`, `moveTask` : refus serveur hors délégation, `expected_revision` et 409, auteur délégué dans l'activité.
- [ ] `PUT /api/cards/:id` vers un board dont l'utilisateur n'est que membre, et sort des étiquettes et de la priorité.
- [ ] `encrypted` et `title: null` sur un board chiffré.
- [ ] Écrans : réglages de la liste, bandeaux de la carte, activité.
