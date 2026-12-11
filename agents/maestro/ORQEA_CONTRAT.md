# Maestro — contrat avec Orqea

Ce que Maestro (V1, « plans confirmés ») attend d'Orqea : routes à exposer au Pod, routes à créer, extensions
d'écriture demandées pour le front, traçabilité SEC-15, droits et formats exacts. Sources : `GET /api` d'Orqea
(copie du 2026-12-10), `GET /api/rules/catalog` (même date), cahier commun et cahier de Maestro, catalogue
`ORQEA_ROUTES` du socle (`packages/core/src/orqea/routes.ts`).

États employés : **existe** (lu dans `GET /api`), **à exposer** (la lecture existe en route publique, il faut son
équivalent sous `/api/mcp` avec la portée `pod`), **à créer**, **à étendre**.

## 0. Principes

- **Le Pod ne fait que lire.** Les outils de Maestro n'ont que le lecteur `GET` du socle, limité aux clés
  `tool: true` du catalogue `ORQEA_ROUTES` (vérifié par `agents/maestro/test/no-write.test.ts` contre un faux
  Orqea qui enregistre chaque requête). Aucune route d'écriture n'est appelée par la passerelle, propositions
  comprises.
- **Le front exécute.** Un plan ou une règle est une proposition `@pod/proposals` (un appel HTTP décrit) ;
  après « Appliquer », le front d'Orqea envoie lui-même l'appel, avec la session de l'utilisateur, et Orqea
  revérifie chaque opération.
- **Portée `pod`.** Conformément au cahier commun (« Routes lues »), le jeton `pod` n'est admis que sur les
  routes de travail montées sous `/api/mcp`. Les chemins publics cités ci-dessous fixent la **forme** des
  réponses que les outils de Maestro savent lire ; les chemins `/api/mcp/...` sont ceux qu'on demande.
- **Hors droits = introuvable.** Tout board, liste ou carte que l'utilisateur ne voit pas répond `404`
  (jamais `403`, sauf `403 TOKEN_SCOPE`). Maestro ne dit jamais « interdit » (SEC-05).
- **Boards chiffrés.** Leur contenu n'est jamais rendu au Pod : un drapeau `encrypted: true` suffit, Maestro
  refuse alors de planifier et le dit (`encrypted_board`).

## 1. Lectures du Pod à exposer sous `/api/mcp` (portée `pod`)

Chaque lecture a une **clé** dans le catalogue du socle (`packages/core/src/orqea/routes.ts`) : un outil ne lit
que par clé. Les clés de Maestro y sont marquées « à créer dans Orqea » (une route sous `/api/mcp`, même quand
l'équivalent public existe) ; les clés partagées gardent l'état du socle.

| Lecture | Clé du catalogue | Route demandée pour le Pod | Équivalent public (forme lue) | État | Droits | Outil |
| --- | --- | --- | --- | --- | --- | --- |
| Détail d'un board | `getBoard` | `GET /api/mcp/boards/:boardId` | `GET /api/boards/:id` → `{ board: { id, title, owner_id, encrypted }, access: "owner" \| "member" }` | à exposer ; **ajouter `encrypted`** | owner ou membre, 404 sinon | tous |
| Listes | `listLists` (socle) | `GET /api/mcp/boards/:boardId/lists` | `GET /api/lists?board_id=` → `{ lists: [{ id, board_id, title, position }] }` | à confirmer contre `workRoutes.js` | owner ou membre | tous |
| Étiquettes | `listLabels` (socle) | `GET /api/mcp/boards/:boardId/labels` | `GET /api/boards/:boardId/labels` → `{ labels: [{ id, title, color }] }` | à confirmer | owner ou membre | tous |
| Priorités | `listPriorities` (socle) | `GET /api/mcp/boards/:boardId/priorities` | aucune route publique ; forme attendue `{ priorities: [{ id, title }] }` | à confirmer | owner ou membre | tous |
| Membres | `listBoardMembers` | `GET /api/mcp/boards/:boardId/members` | `GET /api/boards/:id/members` → `{ members: [{ id, username, role }] }` | à exposer, **sans `email`** | owner ou membre | `list_members`, validation |
| Cartes d'une liste (repli) | `listListCards` | `GET /api/mcp/cards?list_id=` | `GET /api/cards?list_id=` → `{ cards: [...] }` | à exposer (inutile si §2 existe) | owner ou membre de son board | `list_board_cards` (repli) |
| Cartes d'un board, avec ids | `listBoardCards` | `GET /api/mcp/boards/:boardId/tasks?cursor=&limit=` | aucune (§2) | à créer | owner ou membre | `list_board_cards`, validation, chiffres |
| Charge par membre | `getBoardWorkload` | `GET /api/mcp/boards/:boardId/workload?horizon_days=` | aucune (§3) | à créer | owner ou membre | `get_workload` |
| Détail d'une carte | `getTask` (socle) | `GET /api/mcp/tasks/:taskId` | `GET /api/cards/:id` → `{ card: { id, list_id, title, end_datetime, members, ... } }` | à confirmer | carte visible, 404 sinon | validation au-delà de 1000 cartes |
| Règles du board | `listBoardRules` | `GET /api/mcp/boards/:boardId/rules` | `GET /api/boards/:boardId/rules` → `{ rules, canEdit }` | à exposer | owner ou membre ; `canEdit` vrai pour l'owner seul | `propose_rule` |
| Catalogue des règles | `getRulesCatalog` | `GET /api/mcp/rules/catalog` | `GET /api/rules/catalog` | à exposer | tout utilisateur | `propose_rule`, `propose_plan` (complexités) |

Formes tolérées par les lecteurs de Maestro (`packages/tools/src/maestro/board-data.ts`) : objet enveloppe
(`{ lists }`, `{ cards }`…) ou tableau nu ; ids numériques ou chaînes de chiffres. Un membre dont le
`username` ressemble à une adresse e-mail est renommé « Membre n°<id> » : l'adresse ne sort jamais.

## 2. À créer : les cartes d'un board, avec leurs ids (`list_board_cards`)

Le socle a déjà un `list_board_tasks` (clé `listBoardTasks`, `GET /api/mcp/tasks?board_id=&all=true`) qui
rend des **noms** (liste, étiquettes, responsables) pour résumer un board. Un plan a besoin des **ids**.
Deux options, la première préférée :

- **Option A** : enrichir la réponse de `listBoardTasks` de `list_id`, `position`, `assignee_ids`,
  `label_ids`, `priority_id`, `complexity`, `reminder_minutes`, `checklist: { total, done }`, `done`.
  Une seule route sert alors Kéa et Maestro.
- **Option B** : route dédiée `GET /api/mcp/boards/:boardId/tasks?cursor=&limit=`.

Format attendu (B, ou A avec la même forme par carte) :

```json
{
  "tasks": [
    {
      "id": 412, "title": "Maquette de la page d'accueil", "list_id": 31, "position": 2,
      "assignee_ids": [7], "label_ids": [12], "priority_id": 3, "complexity": "medium",
      "start_datetime": null, "end_datetime": "2026-12-12T17:00:00.000Z", "reminder_minutes": null,
      "checklist": { "total": 5, "done": 2 },
      "done": false
    }
  ],
  "next_cursor": "50",
  "total": 120
}
```

- Droits : owner ou membre du board, `404` sinon. Board chiffré : `404` ou `{ encrypted: true }` sans aucune carte.
- Jamais de description longue ni de commentaire. `limit` de 1 à 200 (50 par défaut), tri par position de liste
  puis de carte, cartes archivées exclues.
- `done` : la carte est terminée. Orqea n'a pas d'état « terminé » : en attendant, Maestro le déduit du titre de
  la liste (`Fait`, `Done`, `Terminé`, `Livré`, `Clos`… ; liste d'archives `/^archiv/i`). Un vrai drapeau
  (type de liste « fin ») est demandé.
- **Repli en place** : sans cette route, Maestro lit les listes puis `GET /api/cards?list_id=` liste par liste
  (au plus 1000 cartes lues ; au-delà, les chiffres sont marqués partiels et les cartes citées par un plan sont
  relues une à une).

## 3. À créer : la charge par membre (`get_workload`)

`GET /api/mcp/boards/:boardId/workload?horizon_days=7` (1 à 60)

```json
{
  "horizon_days": 7,
  "chrono_period_days": 30,
  "members": [
    { "user_id": 7, "open_cards": 9, "due_soon": 2, "overdue": 3, "tracked_seconds": 82800 }
  ],
  "unassigned": { "open_cards": 4, "due_soon": 1, "overdue": 1 }
}
```

- Droits : owner ou membre du board, `404` sinon.
- **Agrégats seulement** : `tracked_seconds` est le total Chrono du membre sur les cartes de ce board pendant les
  `chrono_period_days` derniers jours ; jamais un détail par carte, par jour ou par entrée. Maestro jette de
  toute façon tout champ en plus (testé : `workloadLeaksDetail`).
- Membres = owner et membres du board, y compris ceux à zéro.
- **Repli en place** : sans cette route, `get_workload` calcule cartes ouvertes, en retard et à échéance proche
  depuis les cartes, sans Chrono (`source: "estimation"`).
- Question pour Orqea : un membre voit-il dans l'interface le total Chrono d'un collègue sur un board ? Si non,
  `tracked_seconds` doit être `null` pour les autres que le porteur du jeton.

## 4. Ce que le front exécute : la proposition de plan

Un plan est **une** proposition du socle (`@pod/proposals`, événement `proposal` du flux de la passerelle),
validée par `parseProposal` :

```json
{
  "version": 1, "id": "6f1c…-uuid", "agentId": "maestro", "tool": "propose_plan",
  "operation": "board.plan",
  "summary": "Plan « Sprint 12 » (board « Site v2 ») : 6 opération(s) — 2 création(s), 3 modification(s), 1 archivage(s). en retard 3 → 1. Charge (cartes ouvertes) : Léa 2 → 4. Annulable 10 min après application.",
  "call": { "method": "POST", "path": "/api/cards/plan", "body": { "format": "maestro.plan", "version": 1, "…": "…" } },
  "createdAt": "…", "expiresAt": "… (+15 min)"
}
```

Le corps (`PlanBody`, `packages/tools/src/maestro/plan/proposal.ts`, schéma strict `planBodySchema`) est à la
fois ce que montre la vue de plan et ce qui part :

- `board { id, title }`, `title`, `summary` (écrits par le modèle).
- `rows[]` : une ligne par carte (case à cocher) — `index`, `action` (`create` | `update` | `archive`), `cardId`
  ou `ref`, `cardTitle`, `listId`, `description?`, `changes[]` (catalogue bulk, personnes en `member_ids`),
  `reason`, `reversible`, `metricsDelta` (écart creux de la ligne : board et membres).
- `selectedRows` : lignes cochées (toutes au départ). Le front ne peut qu'en retirer.
- `steps[]` : l'aller compilé, dans l'ordre, pour toutes les lignes ; `undo` : `{ windowSeconds: 600, steps,
  irreversible, caveats }`.
- `metrics { horizonDays, before, after, partial }` (board : ouvertes, en retard, échéance proche, sans
  responsable, sans échéance ; par membre : ouvertes, en retard, échéance proche) ; `names` (libellés des
  listes, étiquettes, priorités citées et des membres du board) pour afficher sans relire le board.
- `execution { route: "POST /api/cards/plan", fallback: "sequential_stop_on_error" }`.

Taille : le corps tient dans `MAX_PROPOSAL_BODY_BYTES` (20 000 octets, `@pod/proposals`). Un plan plus gros
n'est pas montré : l'outil rend `plan_too_large` et le modèle le propose en deux temps.

Étapes (`steps[]`, `undo.steps[]`, formats exacts de `GET /api`), chacune avec `rows` (lignes servies) et
`request { method, path, body }` :

| `kind` | Requête | Corps |
| --- | --- | --- |
| `create_list` | `POST /api/lists` | `{ title, board_id }` (liste d'archives absente) |
| `create_card` | `POST /api/cards` | `{ title, list_id, description?, start_datetime?, end_datetime?, reminder_minutes? }` |
| `bulk` | `POST /api/cards/bulk` | `{ card_ids, operations }` : 1 à 200 cartes, 1 à 20 opérations, jamais `delete` ; `cardRows[i]` = ligne de `card_ids[i]` |
| `update_card` (retour seulement) | `PUT /api/cards/:id` | `{ position }` ou `{ title }` |

Références : une carte ou liste créée par le plan est citée `{ "ref": "new-1" }` (ou `"archive-list"`) dans les
étapes suivantes ; on la remplace par l'`id` rendu par la création (`{ card: { id } }`, `{ list: { id } }` ou
`{ id }`). Une étape `create_list` dont la référence est déjà résolue est sautée (le retour réutilise
`archive-list` : la liste d'archives créée par l'aller n'est pas recréée). Ordre : liste d'archives, créations,
attributs groupés (même suite d'opérations = même appel), puis déplacements groupés par liste cible (en
dernier, pour qu'une règle de board déclenchée par un déplacement voie la carte à jour).

Cases décochées : aucune recompilation. `selectRows(body, selectedRows)` (fonction pure du paquet
`@pod/tools`) garde les étapes dont une ligne est cochée (`create_list` si une ligne cochée au moins ;
`create_card`, `update_card` par ligne ; `bulk` réduit aux `card_ids` des lignes cochées, étape vide retirée),
fait de même pour le retour, et donne l'après par `metrics.before` + Σ `metricsDelta` des lignes cochées.

Annulation (10 minutes après application) : `undo.steps` rejoue l'inverse des opérations réversibles —
déplacement et position, assignations, échéances, priorité, étiquettes, complexité, titres ; une carte créée est
archivée. `undo.irreversible` liste ce qui reste (liste d'archives créée, éléments de checklist ajoutés, carte
créée archivée et non supprimée) et `undo.caveats` ce qu'une annulation ne peut pas garantir (les règles de
board déclenchées par l'aller ne sont pas défaites ; une modification faite entre-temps sur les mêmes champs
est écrasée). Le retour peut contenir des `PUT /api/cards/:id` (`{ position }`, `{ title }`) pour rendre les
positions et titres exacts.

Une règle proposée est aussi une proposition (`operation: "rule.create"`) : `call` =
`POST /api/boards/:boardId/rules` avec le corps exact de la règle ; le résumé porte l'explication et les
avertissements (§7).

## 5. Extensions demandées aux écritures

### 5.1 Un plan en une transaction : `POST /api/cards/plan` (**V1 bloquant**)

`POST /api/cards/bulk` applique **les mêmes** opérations à toutes ses cartes, dans une transaction. Un plan
Maestro en fait plusieurs, plus des créations. La proposition de plan est donc **un** appel, à créer :

```http
POST /api/cards/plan
X-Orqea-Agent: maestro
X-Orqea-Agent-Proposal: <proposal.id>

<PlanBody, §4 : format "maestro.plan", version 1, board, rows, selectedRows, steps, undo, metrics, names, execution>
→ 200 { "created": { "archive-list": 77, "new-1": 905 }, "undo": { "expires_at": "…" } }
```

- Orqea revalide le corps (même schéma : `format`, `version`, chemins et méthodes des étapes, jamais `delete`),
  applique `selectRows(body, selectedRows)` (§4) puis **toutes** les étapes retenues dans **une** transaction,
  références résolues au fil de l'eau ; tout ou rien. Mêmes vérifications que `bulk` (même board que
  `board.id`, cartes accessibles), au plus 20 listes, 50 cartes, 60 étapes.
- Le retour (`undo.steps`, avec les références créées) est gardé 10 minutes par Orqea ou renvoyé par le front ;
  annuler = une transaction de même forme.
- Erreurs : `404 { code, missing_ids }` ou `400 { code, field }` ; rien n'est appliqué.
- **En attendant la route** (valeur par défaut du front) : le front rejoue `steps` retenues une à une (route
  `bulk` et créations existantes), s'arrête à la première en échec et propose aussitôt l'annulation de ce qui
  est passé (`execution.fallback`).

### 5.2 Ordre des cartes dans un appel bulk

Les déplacements « en tête » envoient les cartes en ordre inverse pour que l'ordre final suive le plan :
Orqea doit **garantir** que `card_ids` est traité dans l'ordre reçu (`GET /api` le dit des opérations, pas des
cartes).

### 5.3 Archivage

Aucune route d'archivage de carte n'existe. Maestro archive en **déplaçant vers la liste d'archives** du board
(titre commençant par « Archiv », créée par le plan si absente). Demandé : une opération bulk
`archive.set { archived: true | false }` (cartes archivées masquées des vues, réversible), que Maestro
utilisera dès qu'elle sera au catalogue.

### 5.4 Dépendances

Orqea n'a pas de lien entre cartes. Maestro exprime une dépendance par l'ordre des échéances et le dit dans la
raison. Une relation `depends_on` n'est pas demandée pour la V1.

## 6. SEC-15 : auteur délégué

L'appel d'un plan (`POST /api/cards/plan`) ou de chaque étape en mode séquentiel, chaque requête du retour, et
la création d'une règle proposée portent, tirés de l'enveloppe de la proposition :

```http
X-Orqea-Agent: <proposal.agentId>          (maestro)
X-Orqea-Agent-Proposal: <proposal.id>      (uuid)
```

Demandé à Orqea :

- inscrire dans l'activité « Maestro, pour <utilisateur> » : acteur = l'utilisateur (droits inchangés),
  `via_agent = "maestro"`, `proposal_id` = l'uuid ;
- n'accepter que des ids d'agent connus (`kea`, `echo`, `maestro`, `tamis`, `castor`), ignorer les autres ;
- l'en-tête **n'ouvre aucun droit** : il ne sert qu'à la traçabilité ;
- l'exposer dans l'historique de la carte et dans l'activité du board.

## 7. Règles de board (#407)

- Lecture : `{ rules, canEdit }` (§1). Création : proposition `rule.create`, `POST /api/boards/:boardId/rules`,
  **owner seulement**, par le front qui ouvre la fenêtre des règles pré-remplie avec `proposal.call.body` ;
  l'utilisateur l'active en l'enregistrant. Erreurs `{ code, field }`.
- Maestro valide avant d'afficher : types et champs du catalogue (`GET /api/rules/catalog`, sinon instantané du
  2026-12-10, signalé), références du board, 40 règles par board, 10 actions, 8 conditions, 6 groupes, jamais
  `delete`, pas de cascade (une règle ne déclenche pas une règle).
- V1 : aucune action sortante Discord, Slack ou webhook ; `notify_email` vers des **membres du board** désignés
  par id (`user_ids`), jamais une adresse.
- Un membre non propriétaire reçoit `not_owner` : rien n'est montré.

## 8. Droits et erreurs lus par Maestro

| Réponse d'Orqea | Ce que Maestro en fait |
| --- | --- |
| `401` | `unauthorized` (registre du socle) : « Session expirée. » |
| `403 TOKEN_SCOPE` | `unauthorized` : portée insuffisante (configuration), jamais « interdit » à l'utilisateur |
| autre `403`, `404` | `not_found` (« Introuvable (ou inaccessible pour vous). ») ; `404`, `405` ou `501` sur une route à créer : repli (§2, §3) |
| `{ encrypted: true }` (ou `encryption_enabled`) | `encrypted_board` (issue `denied`), aucune autre lecture, jamais de phrase de passe demandée |
| `5xx`, délai | `unavailable` / `timeout` (registre du socle) |

## 9. Récapitulatif côté Orqea

| # | À faire | Priorité |
| --- | --- | --- |
| 1 | Exposer sous `/api/mcp`, portée `pod`, les lectures du §1 (dont `encrypted` sur le détail de board, membres sans e-mail) | V1 bloquant |
| 2 | Cartes d'un board avec ids (§2, option A ou B) | V1 (repli en place, lent au-delà de quelques listes) |
| 3 | Charge par membre, Chrono agrégé (§3) | V1 (repli sans Chrono en place) |
| 4 | Vue de plan dans le front (proposition `board.plan`, cases, `selectRows`), annulation 10 min (§4) | V1 bloquant |
| 5 | `POST /api/cards/plan` en une transaction (§5.1) | V1 bloquant (repli séquentiel du front en attendant) |
| 6 | En-têtes d'auteur délégué inscrits dans l'activité (§6) | V1 |
| 7 | Ordre garanti des `card_ids` d'un bulk (§5.2) | V1.1 |
| 8 | Archivage réel (§5.3), drapeau « liste de fin » (§2) | V1.1 |
