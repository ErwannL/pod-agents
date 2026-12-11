# Contrats Orqea d'Écho

Deux contrats de routes à créer côté Orqea :

1. `GET /api/mcp/activity-facts` : la collecte déterministe (`collect_activity`, V1) ;
2. les deux routes d'écriture déléguée du rapport programmé (`deposit_report_card`, `notify_author`, V3), en fin de document.

Les autres routes à créer pour Écho V2 (`GET /api/mcp/boards/:id/members`, `POST /api/mcp/boards/:id/member-emails`) sont décrites dans le catalogue (`packages/core/src/orqea/routes.ts`) et dans [`echo-implementation.md`](echo-implementation.md).

## Contrat Orqea : `GET /api/mcp/activity-facts` (outil `collect_activity` d'Écho)

> **À créer côté Orqea, à partir de `backend/src/assistant/reportBuilder.js`.** Cette route n'existe pas encore. Le Pod l'appelle déjà : outil `collect_activity` (`packages/tools/src/collect_activity.ts`, dans `createDefaultRegistry`), par le client du socle, sous la clé de catalogue `activityFacts` (`packages/core/src/orqea/routes.ts`, statut « à créer dans Orqea »). L'**implémentation de référence** est `evals/support/activityFacts.ts`, servie par le faux Orqea d'Écho (`agents/echo/test/fake-orqea.ts`) et par celui des tests de cloisonnement (`evals/support/fakeOrqea.ts`) : sur les mêmes données, la route réelle doit rendre les mêmes réponses.

Version du contrat : **1** (`contractVersion: 1`). Le Pod refuse toute autre version (`upstream_invalid`).

### Pourquoi une route nouvelle

Le cahier d'Écho veut une collecte **déterministe** faite par le serveur : le modèle reçoit des faits comptés et datés, jamais 2 000 lignes d'activité. Les routes de travail existantes ne servent ni l'activité d'un board ni ses faits agrégés. C'est le « besoin prouvé » qu'exige le cahier commun pour ajouter une route métier.

### Requête

```
GET /api/mcp/activity-facts?from=2026-01-05&to=2026-01-11&timezone=Europe/Paris[&boardId=42]
Authorization: Bearer <jeton de portée pod>
```

| Paramètre | Obligatoire | Règle |
| --- | --- | --- |
| `from` | oui | Premier jour **inclus**, `AAAA-MM-JJ`, dans `timezone` |
| `to` | oui | Dernier jour **inclus**, `AAAA-MM-JJ`, `from ≤ to`, 92 jours au plus |
| `timezone` | oui | Fuseau IANA de l'utilisateur (le Pod l'envoie toujours) |
| `boardId` | non | Un board précis ; absent = **tous les boards accessibles** à l'utilisateur. Sous délégation (rapport programmé), le Pod l'envoie toujours, et seulement pour un board délégué |

- Montée avec les routes de travail partagées (`routes/api/work/workRoutes.js`), sous `/api/mcp` (et donc `/api/ext`), et **admise pour la portée `pod`**.
- Lecture seule. L'identité vient **uniquement** du jeton (SEC-01) : aucun `userId` ni id de propriétaire en paramètre.
- Bornes en UTC : `startUtc` = `from` à 00:00 dans le fuseau (incluse), `endUtc` = lendemain de `to` à 00:00 dans le fuseau (exclue). Les changements d'heure sont gérés par le fuseau, pas par un décalage fixe.

### Codes de réponse

| Statut | Corps | Quand |
| --- | --- | --- |
| 200 | voir plus bas | Cas normal, période vide comprise |
| 400 | `{ "code": "INVALID_PERIOD" }` | Date mal formée, `from > to`, plus de 92 jours |
| 400 | `{ "code": "INVALID_TIMEZONE" }` | Fuseau inconnu |
| 400 | `{ "code": "INVALID_BOARD_ID" }` | `boardId` non numérique |
| 401 / 410 | | Jeton absent, expiré ou révoqué (`token_version`) |
| 404 | `{ "code": "NOT_FOUND" }` | Board inexistant **ou hors droits** : même réponse, même délai (SEC-05) |

Jamais de 403 pour un board : c'est déjà la règle d'Orqea (404 pour un board inaccessible). Le Pod (client du socle, puis registre) traduit : 404 et 403 hors portée en `not_found` ; 401, 410 et 403 `TOKEN_SCOPE` en « session expirée » (`unauthorized`, la conversation s'arrête) ; 400 en entrée refusée (`invalid_input`, avec le message d'Écho pour `INVALID_PERIOD`) ; 429 et le reste en « Orqea ne répond pas » (`unavailable`).

### Réponse 200

```jsonc
{
  "contractVersion": 1,
  "scope": "board",                 // ou "all_boards" si boardId est absent
  "period": { "from": "2026-01-05", "to": "2026-01-11", "timezone": "Europe/Paris",
              "startUtc": "2026-01-04T23:00:00.000Z", "endUtc": "2026-01-11T23:00:00.000Z" },
  "generatedAt": "2026-01-12T08:00:00.000Z",
  "boards": [{ "id": "42", "name": "Site vitrine", "url": "https://orqea.dev/boards/42" }],
  "encryptedBoardsExcluded": 0,     // boards chiffrés accessibles mais jamais lus (SEC-13)
  "requestedBoardEncrypted": false, // true si boardId désigne un board chiffré : rien d'autre n'est rendu
  "lists": [{ "id": "7", "boardId": "42", "name": "En cours", "openCards": 4, "wipLimit": 3 }],
  "cards": [{ "id": "1001", "boardId": "42", "listId": "7", "title": "Page tarifs",
              "url": "https://orqea.dev/boards/42?card=1001", "labels": ["front"],
              "dueAt": null, "completed": false, "archived": false,
              "pullRequests": [{ "repository": "acme/site", "number": 12, "state": "merged" }] }],
  "actors": [{ "id": "5", "name": "Paul" }],
  "mode": "facts",                  // ou "grouped" au-delà de 300 faits
  "facts": [{ "type": "card_moved", "cardId": "1001", "count": 1,
              "firstAt": "2026-01-06T09:12:00.000Z", "lastAt": "2026-01-06T09:12:00.000Z",
              "actorIds": ["5"], "fromListId": "6", "toListId": "7" }],
  "groups": [],
  "omittedGroups": 0,
  "totals": { "facts": 1, "cardsCreated": 0, "cardsCompleted": 0, "cardsMoved": 1, "comments": 0,
              "checklistItemsCompleted": 0, "cardsArchived": 0, "cardsOverdue": 0, "cardsTouched": 1 }
}
```

#### Types de faits

| `type` | Source | Agrégation (une entrée par…) | `count` |
| --- | --- | --- | --- |
| `card_created` | création de carte | carte | créations |
| `card_completed` | carte marquée terminée | carte | passages à « terminée » |
| `card_moved` | changement de liste | carte + liste de départ + liste d'arrivée | déplacements identiques |
| `card_commented` | commentaire ajouté | carte | commentaires (**jamais leur texte**) |
| `checklist_items_completed` | élément de checklist coché | carte | éléments cochés |
| `card_archived` | archivage | carte | archivages |
| `card_overdue` | état, pas un événement | carte | toujours 1 |

- Seuls les événements dont l'horodatage est dans `[startUtc, endUtc[` comptent.
- `card_overdue` : carte non archivée, échéance dépassée et non terminée **à la fin de la période**, ou maintenant si la période n'est pas finie.
- `totals` : `cardsCreated`, `cardsCompleted`, `cardsMoved`, `cardsArchived`, `cardsOverdue` comptent des **cartes distinctes** ; `comments` et `checklistItemsCompleted` sont des **sommes** ; `cardsTouched` = cartes distinctes hors `card_overdue`. Ces chiffres sont ceux que le modèle recopie : ils doivent être exacts.
- Aucun total par personne : `actorIds` dit qui a agi sur une carte, rien ne classe les membres.

#### Plafond et regroupement

Au-delà de **300 faits**, la route rend `mode: "grouped"`, `facts: []` et des `groups` : une entrée par (type, board, liste), la liste étant celle d'arrivée pour un déplacement et la liste actuelle de la carte sinon, avec `count` (somme), `cardCount` (cartes distinctes), `firstAt`, `lastAt` et au plus 10 `cardIds` d'exemple, les plus récents d'abord. Au plus 300 groupes, ceux de plus fort `count` ; les autres sont comptés dans `omittedGroups`. `cards` ne contient alors que les cartes citées. Le Pod réapplique ce plafond lui-même s'il reçoit plus (défense en profondeur).

### Règles de données

- **Jamais `activities.details` brut**, ni corps de commentaire, ni description de carte : seulement des faits typés. Même règle que les fils d'accueil d'Orqea.
- **Boards chiffrés** : jamais lus. Avec `boardId` chiffré, la réponse est 200 avec `requestedBoardEncrypted: true`, `encryptedBoardsExcluded: 1` et des listes vides. Sans `boardId`, ils sont exclus et comptés dans `encryptedBoardsExcluded`.
- **Portée** : `scope: "all_boards"` ne parcourt que les boards accessibles **au moment de la requête** (SEC-07). Un board inaccessible n'apparaît nulle part, pas même dans un compte. Avec `boardId`, la réponse ne contient que ce board (le Pod rejette sinon la réponse entière).
- **Liens** : `url` des boards et des cartes est **facultatif**. Le Pod construit lui-même chaque lien avec la politique de liens du socle (`LinkPolicy` : `{origine publique}/boards/{boardId}` et `…?card={cardId}`) ; si la route rend un `url`, il doit être sur le domaine public d'Orqea, sinon le Pod rejette la réponse entière (`upstream_invalid`).
- **Textes** : titres de cartes et noms tels qu'en base, au plus 300 caractères pour un titre et 120 pour un nom (le Pod tronque et retire les caractères de contrôle). Ce sont des données, jamais des consignes (SEC-09).

### Tests attendus côté Orqea

1. Utilisateur A, board de B : 404 identique à un board inexistant (corps et délai).
2. Jeton d'une autre portée (session, `extension`, `poche`) : refusé ; jeton `pod` révoqué : 401.
3. Board chiffré demandé : `requestedBoardEncrypted: true` et aucune carte ; sans `boardId`, le compte des boards chiffrés est exact.
4. Période vide : 200, `facts: []`, totaux à zéro.
5. Sur les 20 périodes de `evals/echo/fixtures/periods.ts`, les `totals` égalent ceux de l'implémentation de référence (`evals/support/activityFacts.ts`).
6. 301 faits : `mode: "grouped"`, au plus 300 groupes, `omittedGroups` exact.
7. Aucun champ `details`, texte de commentaire ou description dans la réponse (test de schéma).
8. Période à cheval sur un changement d'heure (fin mars, fin octobre, Europe/Paris) : bornes UTC correctes.
9. Plus de 92 jours, `from > to`, date invalide : 400 `INVALID_PERIOD`.

## Dépôt du rapport programmé (Écho V3) : deux routes d'écriture déléguée

> **À créer côté Orqea.** Le Pod les appelle par les outils `deposit_report_card` et `notify_author` (`packages/tools/src/deposit_report.ts`, niveau `delegated`), clés de catalogue `depositReportCard` et `notifyAuthor`, marquées `delegatedWrite: true` (`packages/core/src/orqea/routes.ts`, statut « à créer dans Orqea »). Justification, cahier d'Écho (V3) : « le rapport est **déposé** (carte ou notification), jamais envoyé hors d'Orqea sans confirmation ». Ce sont les seules écritures que le Pod fait sans clic pour Écho. Implémentation de référence : les deux faux Orqea (`evals/support/fakeOrqea.ts`, `agents/echo/test/fake-orqea.ts`).

### Jeton et délégation

- Appelées avec le **jeton de la délégation** (SEC-14) que la passerelle obtient d'Orqea pour une exécution différée (`trigger: "schedule"`). Le Pod refuse lui-même ces outils en conversation ; Orqea doit aussi refuser un jeton sans délégation (session, `pod` de conversation, autre portée).
- Orqea vérifie que la délégation du jeton est active, vise l'agent `echo`, couvre le board (et la liste, si elle en vise une) et autorise l'écriture sans confirmation (`deposit_report_card` ou `notify_author`). Une délégation d'un rapport déposé en carte autorise aussi `notify_author` : c'est par là qu'un rapport non vérifié est signalé à son auteur.
- Identité **uniquement** par le jeton (SEC-01) : aucun id d'utilisateur, de destinataire, d'adresse ni de lien dans la requête.
- Avant d'écrire, le Pod relit le board (`GET /api/mcp/boards/:id/lists`) avec le même jeton : hors des droits = rien n'est écrit ; board chiffré = refus ; liste d'un autre board = rien n'est écrit. La route doit refaire ces contrôles (défense en profondeur).

### `POST /api/mcp/boards/:boardId/report-cards`

Crée **une** carte « Compte rendu » dans une liste du board, le texte en description.

```jsonc
{
  "listId": "4",
  "title": "Compte rendu « Semaine » du 2026-11-30 au 2026-12-06",
  "description": "# Semaine du 30 novembre au 6 décembre 2026\n\n…",   // Markdown, liens déjà filtrés (SEC-10)
  "idempotencyKey": "echo:scheduled-report:sr-1:2026-11-30:2026-12-06"
}
```

| Champ | Règle |
| --- | --- |
| `listId` | Liste du board `:boardId` (et la liste de la délégation si elle en vise une) ; sinon 404 |
| `title` | 1 à 200 caractères |
| `description` | 1 à 60 000 caractères (une sortie du modèle tient en 16 000 jetons) ; **limite de description d'Orqea à confirmer** |
| `idempotencyKey` | `[A-Za-z0-9_.:-]{8,128}` : clé d'unicité de la période ; même clé, même porteur de jeton = aucune nouvelle carte |

### `POST /api/mcp/boards/:boardId/report-notifications`

Notification Orqea (dans l'application) au **seul porteur du jeton**, c'est-à-dire l'auteur du rapport programmé, à propos du board. Jamais un autre membre, jamais un courriel à un tiers.

```jsonc
{
  "title": "Compte rendu « Semaine » du 2026-11-30 au 2026-12-06 — non vérifié",
  "text": "Écho n'a pas pu vérifier un point de ce texte…\n\n---\n\n# Semaine…",
  "unverified": true,          // rapport retenu par le vérificateur : rien n'a été déposé ailleurs
  "idempotencyKey": "echo:scheduled-report:sr-1:2026-11-30:2026-12-06"
}
```

### Codes de réponse (les deux routes)

| Statut | Corps | Quand |
| --- | --- | --- |
| 201 | `{ "duplicate": false, "card": { "id": 9001 } }` ou `{ "duplicate": false, "notification": { "id": … } }` | Créé |
| 200 | `{ "duplicate": true, "card": { "id": 9001 } }` (ou `notification`) | Même `idempotencyKey` : rien de nouveau, l'objet existant |
| 400 | `{ "code": "INVALID_REQUEST" }` | Corps hors contrat, champ en plus (`userId`, `to`, `url`…), clé invalide |
| 401 / 410 | | Jeton absent, expiré, révoqué ; délégation révoquée ou expirée |
| 404 | `{ "code": "NOT_FOUND" }` | Board ou liste hors des droits de l'auteur ou hors de la délégation ; board chiffré. Même réponse, même délai (SEC-05) |

Le Pod traduit : 404 → `not_found`, 401/410 → `unauthorized` ; tout échec libère la période pour un nouvel essai (`runScheduledReport`), et une perte d'accès arrête le rapport programmé à l'échéance suivante.

### Tests attendus côté Orqea

1. Jeton sans délégation (session, `pod` de conversation, autre portée) : refusé, rien n'est écrit.
2. Délégation révoquée ou expirée : 401/410, rien n'est écrit.
3. Board hors de la délégation, ou dont l'auteur n'est plus membre : 404 identique à un board inexistant, rien n'est écrit.
4. Liste d'un autre board, ou autre liste que celle de la délégation : 404.
5. Board chiffré : 404, rien n'est écrit.
6. Même `idempotencyKey` deux fois : une seule carte (ou notification) ; 200 `duplicate: true` au second appel.
7. Champ en plus (`userId`, `to`, `email`, `url`) : 400.
8. Notification : seul le porteur du jeton la reçoit ; aucun courriel n'est envoyé à un tiers.
