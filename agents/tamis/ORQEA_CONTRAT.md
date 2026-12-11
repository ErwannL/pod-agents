# Tamis — ce qu'Orqea doit fournir

Ce contrat liste ce que Tamis attend d'Orqea, côté backend et côté front. L'Orqea simulé (`simulation/orqea-simule.ts`) le reproduit et tous les tests s'appuient dessus : chaque point ci-dessous est donc **à confirmer** contre le code d'Orqea (`routes/api/work/workRoutes.js`, `relais/eventCatalog.js`). Si une route s'appelle autrement, il n'y a qu'un endroit à corriger côté Pod : `packages/tools/src/tamis/orqea.ts` (`ROUTES_POD`, `ROUTES_FRONT`).

Conventions : JSON en snake_case, ids entiers, dates ISO 8601 UTC. Hors des droits, Orqea répond **404**, jamais 403 (SEC-05).

## 1. Déclencheur : `card.created` vers `POST /agents/tamis/runs`

Quand une carte est créée dans une liste surveillée par une délégation Tamis active, Orqea émet l'événement par sa file sortante : `emitEvent("card.created", …)` écrit dans `relais_outbox`, et le relais livre au Pod, avec réessais et livraison unique.

- Ajouter `card.created` à `relais/eventCatalog.js`, avec la charge utile ci-dessous.
- Appel : `POST /agents/tamis/runs`, authentifié par le **secret de service** dédié du Pod (jamais le jeton admin).
- Le Pod ne croit rien du corps : il revalide chaque champ (`analyserEvenement`) et relit la carte avec le jeton.

```json
{
  "delegationId": "del_42",
  "event": {
    "id": "evt_9f1c",
    "type": "card.created",
    "boardId": 10,
    "listId": 100,
    "cardId": 4001,
    "revision": 1,
    "actor": { "type": "system" },
    "source": "form",
    "occurredAt": "2026-12-10T09:02:00Z"
  }
}
```

| Champ | Attendu |
| --- | --- |
| `revision` | Compteur de version de la carte, incrémenté à chaque écriture. Sert à l'idempotence (`carte + révision`) et à `If-Match`. |
| `actor.type` | `user`, `agent` ou `system`. |
| `actor.userId` | Utilisateur à l'origine (ou pour qui l'agent agit). |
| `actor.agentId` | Agent auteur, par exemple `tamis` pour une écriture de Tamis. |
| `actor.via` | Chaîne causale : agents à l'origine de l'action, **propagée par les règles de board** (#407). Une carte créée par une règle que Tamis a déclenchée porte `via: ["tamis"]` ; Tamis l'ignore (pas de boucle). |
| `source` | `form`, `poche`, `bug_report`, `vigie`, `extension`, `mcp`, `manual`, `rule`, `agent`… Tamis ne trie par défaut que les six premières. |

Seul `card.created` déclenche. Les autres événements sont inutiles à Tamis : Orqea peut ne pas les lui envoyer.

## 2. Délégation et jeton délégué

La délégation se crée dans les **réglages de la liste** (« Trier avec Tamis »), par un utilisateur qui a accès au board. Le Pod la reçoit dans le contexte d'exécution (`GET /api/me` avec le jeton délégué renvoie l'utilisateur **et** la délégation) :

```json
{
  "id": "del_42",
  "agent_id": "tamis",
  "user_id": 1,
  "board_ids": [10, 11, 30],
  "list_id": 100,
  "tools": ["get_task", "list_lists", "list_labels", "list_priorities", "search_tasks", "propose_triage", "apply_triage", "propose_merge", "propose_move_board"],
  "allowed_writes": ["label", "priority", "move_same_board"],
  "created_at": "2026-12-01T08:00:00Z",
  "options": { "tamis.trier_manuelles": false, "tamis.passer_essai": false, "tamis.resume_quotidien": true, "tamis.fuseau": "Europe/Paris" }
}
```

- `board_ids[0]` est le board de la liste surveillée ; les suivants sont les boards vers lesquels Tamis peut **proposer** un changement de board (V3). Tamis n'y lit que les listes, jamais les cartes.
- `allowed_writes` vide = V1 (suggestions seules). Valeurs possibles : `label`, `priority`, `move_same_board`.
- `created_at` démarre la période d'essai de 7 jours et borne le rattrapage.
- La délégation **tombe** quand l'utilisateur perd l'accès au board (Orqea répond alors 404 sur le board) ; révoquée, son jeton est refusé (401).
- Un board chiffré ne peut pas recevoir de délégation Tamis : Orqea masque la case, et le Pod refuse de toute façon (`GET /agents/tamis/boards/:boardId/activable`).

Pour les exécutions différées, le Pod a besoin d'un **jeton `pod` délégué** (portée `pod`, lié à la délégation, 15 min) : à frapper par Orqea à la demande du Pod, avec le secret de service, pour une délégation donnée. Pour le lot horaire, le Pod a aussi besoin de la **liste des délégations Tamis actives**. Les deux points sont communs à tous les agents différés et relèvent du socle ; Tamis n'en suppose que le résultat (`env.ctxDelegue` dans la simulation).

## 3. Lectures (jeton `pod`, routes de travail `/api/mcp`)

| Route | Réponse attendue |
| --- | --- |
| `GET /api/mcp/boards/:id` | `{ "board": { "id", "title", "encrypted" } }` ; `title: null` et `encrypted: true` pour un board chiffré ; 404 hors droits ou hors délégation. |
| `GET /api/mcp/cards/:id` | `{ "card": { "id", "board_id", "list_id", "title", "description", "label_ids", "priority_id", "revision", "source", "created_at", "archived", "created_by": { "type", "user_id", "agent_id", "via" } } }` |
| `GET /api/mcp/boards/:id/lists` | `{ "lists": [{ "id", "board_id", "title", "position" }] }` |
| `GET /api/mcp/boards/:id/labels` | `{ "labels": [{ "id", "board_id", "title" }] }` |
| `GET /api/mcp/boards/:id/priorities` | `{ "priorities": [{ "id", "board_id", "title", "rank" }] }` |
| `GET /api/mcp/cards/search?q=&board_id=&limit=` | `{ "cards": [{ "id", "board_id", "list_id", "title" }] }`. Le filtre `board_id` doit être appliqué **dans la requête SQL**, pas après (SEC-07). Le Pod rejette quand même tout résultat d'un autre board. |
| `GET /api/mcp/lists/:id/cards?created_after=&limit=` | `{ "cards": [...] }`, mêmes champs que la carte, triées par `created_at` puis `id` croissants, archivées exclues. Sert au rattrapage horaire. |

Les lectures acceptent un jeton délégué et n'exposent que les boards de la délégation.

## 4. Écritures déléguées (V2, jeton délégué, sans clic)

| Geste | Route |
| --- | --- |
| `label` | `POST /api/mcp/cards/:id/labels` `{ "label_id" }` |
| `priority` | `PUT /api/mcp/cards/:id/priority` `{ "priority_id" }` |
| `move_same_board` | `POST /api/mcp/cards/:id/move` `{ "list_id" }` |

Orqea doit, **côté serveur** :

- refuser (404) un jeton délégué sur toute autre route d'écriture, et tout geste absent de `allowed_writes` ;
- refuser (422) une étiquette, une priorité ou une liste d'un autre board ;
- honorer l'en-tête `If-Match: <révision>` : 409 si la carte a changé ; réponse `{ "card": { "id", "revision" } }` avec la nouvelle révision ;
- inscrire l'écriture dans l'activité de la carte avec l'agent comme **auteur délégué** : « Tamis, pour Paul » (SEC-15) ;
- émettre l'événement de cette écriture avec `actor: { "type": "agent", "userId": 1, "agentId": "tamis" }`, et propager `via: ["tamis"]` à tout ce qu'une règle de board déclenche ensuite.

## 5. Routes du front (session de l'utilisateur)

Sur « Accepter », le front exécute **les appels exacts** stockés dans la suggestion (`propositions[].calls`), avec la session de l'utilisateur, puis note la décision. Formes possibles, et elles seules :

| Appel | Usage |
| --- | --- |
| `POST /api/cards/:id/labels` `{ "label_id" }` | ajouter une étiquette |
| `DELETE /api/cards/:id/labels/:labelId` | retirer une étiquette (annulation) |
| `PUT /api/cards/:id` `{ "priority_id" }` | poser ou rétablir une priorité |
| `POST /api/cards/:id/move` `{ "list_id" }` | déplacer dans le board |
| `POST /api/cards/:id/comments` `{ "content" }` | informations manquantes, fusion par commentaires |
| `POST /api/cards/:id/move-board` `{ "board_id", "list_id" }` | changement de board |

Ces routes refusent un jeton délégué : seul l'utilisateur les appelle.

## 6. Interface dans Orqea

Routes du Pod, relatives à `/agents/tamis`, appelées avec le jeton `pod` de l'utilisateur connecté (404 pour qui ne voit pas la liste ou la carte) :

| Écran | Route |
| --- | --- |
| Bandeau de la carte « Tamis suggère… Accepter / Ignorer » | `GET /cartes/:cardId/suggestions` puis `POST /suggestions/:suggestionId/decision` `{ "decision": "acceptee" \| "ignoree" }` |
| « Rangé par Tamis · Annuler » (7 jours) | `GET /tris/:triId/annulation` (appels inverses à exécuter) puis `POST /tris/:triId/annulation` ; 410 après 7 jours |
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

- Notifications (via le socle) : résumé quotidien facultatif ; alerte avec incident Vigie quand le quota du propriétaire est épuisé, puis à la reprise.
- Effacement : le chemin unique d'Orqea (`privacy/accountErasure.js`) appelle `DELETE /users/:id/data` du Pod, qui efface suggestions, journal et état des délégations de l'utilisateur.
- Conservation : 90 jours, purge quotidienne.

## 8. À confirmer côté Orqea

- [ ] `card.created` dans `relais/eventCatalog.js`, avec `revision`, `actor` (dont `via`) et `source`.
- [ ] Propagation de `via` par les règles de board (#407).
- [ ] Délégations avec `board_ids`, `list_id`, `allowed_writes`, `created_at`, `options` ; chute à la perte d'accès.
- [ ] Jeton `pod` délégué frappé pour le Pod, et liste des délégations actives (socle).
- [ ] Noms et formes des routes `/api/mcp` ci-dessus dans `workRoutes.js`, dont `cards/search` filtré par `board_id` en SQL et `lists/:id/cards?created_after=`.
- [ ] Écritures déléguées : refus serveur hors `allowed_writes`, `If-Match` et 409, auteur délégué dans l'activité.
- [ ] `encrypted` et `title: null` sur un board chiffré.
- [ ] Écrans : réglages de la liste, bandeaux de la carte, activité.
