# Tamis — ce qu'Orqea doit fournir

Ce contrat liste ce que Tamis attend d'Orqea, côté backend et côté front. Les routes du Pod sont celles du **catalogue du socle** (`packages/core/src/orqea/routes.ts`, avec leur statut : « confirmée par GET /api », « à confirmer contre workRoutes.js », « à créer dans Orqea ») ; Tamis n'en appelle aucune autre. L'Orqea simulé (`test/simulation/orqea-simule.ts`), servi comme `fetch` au vrai client Orqea du socle, reproduit ce contrat, et tous les tests s'appuient dessus : chaque point ci-dessous reste **à confirmer** contre le code d'Orqea (`routes/api/work/workRoutes.js`, `relais/eventCatalog.js`).

Conventions : JSON en snake_case, ids entiers côté Orqea (texte dans le contexte du socle), dates ISO 8601 UTC. Hors des droits, Orqea répond **404**, jamais 403 (SEC-05).

## 1. Déclencheur : `card.created` vers `POST /agents/tamis/runs`

Quand une carte est créée dans une liste surveillée par une délégation Tamis active, Orqea émet l'événement par sa file sortante : `emitEvent("card.created", …)` écrit dans `relais_outbox`, et le relais livre au Pod, avec réessais et livraison unique.

- Ajouter `card.created` à `relais/eventCatalog.js`, avec la charge utile ci-dessous.
- Appel : `POST /agents/tamis/runs` de la passerelle du socle, authentifié par le **secret de service** `POD_RUNS_SECRET` (jamais le jeton admin). Corps validé par le socle (`runEventSchema`, objet strict) ; Tamis le revalide (`versEvenementCarte`) et relit la carte avec le jeton.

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
| `revision` | **Requis par Tamis** (optionnel dans le socle). Compteur de version de la carte, incrémenté à chaque écriture. Sert à l'idempotence (`carte + révision`) et à `expected_revision`. |
| `actor` | Id Orqea de l'utilisateur à l'origine, s'il y en a un (jamais un nom). |
| `source` | **Requis par Tamis**. `form`, `poche`, `bug_report`, `vigie`, `extension`, `mcp`, `manual`, `rule`, `agent`… Tamis ne trie par défaut que les six premières, et jamais `rule` ni `agent`. |

Pas de boucle : l'événement du socle ne porte ni le type d'auteur ni la chaîne causale. Orqea doit donc donner `source: "agent"` à toute écriture d'agent, et `source: "rule"` à toute carte créée par une règle de board (#407), même déclenchée par Tamis. La chaîne causale reste lue dans `created_by.via` de la carte, au rattrapage (§ 3).

Seul `card.created` déclenche. Les autres événements sont inutiles à Tamis : Orqea peut ne pas les lui envoyer. Le lot horaire arrive par le même point, avec `"trigger": "schedule"` et sans `event`.

## 2. Délégation et jeton délégué

La délégation se crée dans les **réglages de la liste** (« Trier avec Tamis »), par un utilisateur qui a accès au board. Le socle la reçoit avec le contexte (`Delegation` de `@pod/core`) :

```json
{
  "id": "del_42",
  "agentId": "tamis",
  "boardIds": ["10", "11", "30"],
  "listId": "100",
  "tools": ["propose_triage", "apply_triage", "propose_merge", "propose_move_board"],
  "writesWithoutConfirmation": ["apply_triage", "apply_triage:label", "apply_triage:priority", "apply_triage:move_same_board"],
  "createdAt": "2026-12-01T08:00:00Z",
  "options": { "tamis.trier_manuelles": false, "tamis.passer_essai": false, "tamis.resume_quotidien": true, "tamis.fuseau": "Europe/Paris" }
}
```

- `boardIds[0]` est le board de la liste surveillée ; les suivants sont les boards vers lesquels Tamis peut **proposer** un changement de board (V3). Tamis n'y lit que les listes, jamais les cartes.
- `writesWithoutConfirmation` vide = V1 (suggestions seules). Pour la V2, il contient `apply_triage` (sans quoi le registre du socle refuse l'outil) et un `apply_triage:<geste>` par geste coché : `label`, `priority`, `move_same_board`.
- `createdAt` démarre la période d'essai de 7 jours et borne le rattrapage ; `options` porte les réglages de la liste. **Ces deux champs n'existent pas encore dans `Delegation`** : attendus du socle (`agents/tamis/src/socle.ts`).
- La délégation **tombe** quand l'utilisateur perd l'accès au board ; révoquée, son jeton est refusé (401 `TOKEN_REVOKED`).
- Un board chiffré ne peut pas recevoir de délégation Tamis : Orqea masque la case, et le Pod refuse de toute façon (`GET /agents/tamis/boards/:boardId/activable`).

Pour les exécutions différées, le Pod a besoin d'un **jeton `pod` délégué** (portée `pod`, lié à la délégation, 15 min), frappé par Orqea à la demande du Pod avec le secret de service, et de la **liste des délégations Tamis actives** pour le lot horaire. Les deux points sont communs à tous les agents différés et relèvent du socle ; Tamis n'en suppose que le résultat (`env.ctxDelegue` dans la simulation).

## 3. Lectures (jeton `pod`, routes `/api/mcp` du catalogue)

| Route du catalogue | Réponse attendue par Tamis |
| --- | --- |
| `listBoards` `GET /api/mcp/boards` | `{ "boards": [{ "id", "title", "encrypted", "role" }] }` ; `title: null` et `encrypted: true` pour un board chiffré ; seulement les boards de la délégation avec un jeton délégué. |
| `getTask` `GET /api/mcp/tasks/:taskId` | `{ "task": { "id", "board_id", "list_id", "title", "description", "label_ids", "priority_id", "revision", "source", "created_at", "archived", "created_by": { "type", "user_id", "agent_id", "via" } } }` ; 404 hors droits. |
| `listLists` `GET /api/mcp/boards/:boardId/lists` | `{ "lists": [{ "id", "board_id", "title", "position" }] }` |
| `listLabels` `GET /api/mcp/boards/:boardId/labels` | `{ "labels": [{ "id", "board_id", "title" }] }` |
| `listPriorities` `GET /api/mcp/boards/:boardId/priorities` | `{ "priorities": [{ "id", "board_id", "title", "rank" }] }` |
| `searchTasks` `GET /api/mcp/search?q=&board_id=&limit=` | `{ "tasks": [{ "id", "board_id", "list_id", "title" }] }`. Le filtre `board_id` doit être appliqué **dans la requête SQL**, pas après (SEC-07). Le Pod rejette quand même tout résultat d'un autre board. |
| `listListTasks` `GET /api/mcp/lists/:listId/tasks?created_after=&limit=` (**ajoutée au catalogue pour Tamis, à créer**) | `{ "tasks": [...] }`, mêmes champs que `getTask`, triées par `created_at` puis `id` croissants, archivées exclues, `limit` ≤ 200. Sert au rattrapage horaire. |

Champs dont Tamis a besoin et que les outils partagés du socle ne rendent pas : `revision`, `label_ids`, `priority_id`, `source`, `created_at`, `archived`, `created_by`. Les lectures acceptent un jeton délégué et n'exposent que les boards de la délégation.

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

- Notifications (notifieur attendu du socle) : résumé quotidien facultatif ; alerte avec incident Vigie quand le quota du propriétaire est épuisé, puis à la reprise.
- Effacement : le chemin unique d'Orqea (`privacy/accountErasure.js`) appelle `DELETE /users/:id/data` du Pod, qui efface suggestions, journal et état des délégations de l'utilisateur (`eraseUserData`).
- Conservation : 90 jours, purge quotidienne (`purge`).

## 8. À confirmer côté Orqea

- [ ] `card.created` dans `relais/eventCatalog.js`, avec `revision` et `source` toujours remplis.
- [ ] `source: "agent"` pour les écritures d'agent, `source: "rule"` pour les cartes des règles de board, et `created_by.via` propagé par les règles (#407).
- [ ] Délégations avec `boardIds`, `listId`, gestes cochés, `createdAt`, `options` ; chute à la perte d'accès.
- [ ] Jeton `pod` délégué frappé pour le Pod, et liste des délégations actives (socle).
- [ ] Routes du catalogue « à confirmer » (`listBoards`, `getTask`, vocabulaire) avec les champs du § 3 ; « à créer » : `searchTasks` filtré par `board_id` en SQL, `listListTasks`.
- [ ] Écritures déléguées `addTaskLabel`, `setTaskPriority`, `moveTask` : refus serveur hors délégation, `expected_revision` et 409, auteur délégué dans l'activité.
- [ ] `PUT /api/cards/:id` vers un board dont l'utilisateur n'est que membre, et sort des étiquettes et de la priorité.
- [ ] `encrypted` et `title: null` sur un board chiffré.
- [ ] Écrans : réglages de la liste, bandeaux de la carte, activité.
