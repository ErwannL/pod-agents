# Contrat Orqea : `GET /api/mcp/activity-facts` (outil `collect_activity` d'Écho)

> **À créer côté Orqea, à partir de `backend/src/assistant/reportBuilder.js`.** Cette route n'existe pas encore. Le Pod l'appelle déjà : outil `collect_activity` (`packages/tools/src/collect_activity.ts`, dans `createDefaultRegistry`), par le client du socle, sous la clé de catalogue `activityFacts` (`packages/core/src/orqea/routes.ts`, statut « à créer dans Orqea »). L'**implémentation de référence** est `evals/support/activityFacts.ts`, servie par le faux Orqea d'Écho (`agents/echo/test/fake-orqea.ts`) et par celui des tests de cloisonnement (`evals/support/fakeOrqea.ts`) : sur les mêmes données, la route réelle doit rendre les mêmes réponses.

Version du contrat : **1** (`contractVersion: 1`). Le Pod refuse toute autre version (`upstream_invalid`).

## Pourquoi une route nouvelle

Le cahier d'Écho veut une collecte **déterministe** faite par le serveur : le modèle reçoit des faits comptés et datés, jamais 2 000 lignes d'activité. Les routes de travail existantes ne servent ni l'activité d'un board ni ses faits agrégés. C'est le « besoin prouvé » qu'exige le cahier commun pour ajouter une route métier.

## Requête

```
GET /api/mcp/activity-facts?from=2026-01-05&to=2026-01-11&timezone=Europe/Paris[&boardId=42]
Authorization: Bearer <jeton de portée pod>
```

| Paramètre | Obligatoire | Règle |
| --- | --- | --- |
| `from` | oui | Premier jour **inclus**, `AAAA-MM-JJ`, dans `timezone` |
| `to` | oui | Dernier jour **inclus**, `AAAA-MM-JJ`, `from ≤ to`, 92 jours au plus |
| `timezone` | oui | Fuseau IANA de l'utilisateur (le Pod l'envoie toujours) |
| `boardId` | non | Un board précis ; absent = **tous les boards accessibles** à l'utilisateur |

- Montée avec les routes de travail partagées (`routes/api/work/workRoutes.js`), sous `/api/mcp` (et donc `/api/ext`), et **admise pour la portée `pod`**.
- Lecture seule. L'identité vient **uniquement** du jeton (SEC-01) : aucun `userId` ni id de propriétaire en paramètre.
- Bornes en UTC : `startUtc` = `from` à 00:00 dans le fuseau (incluse), `endUtc` = lendemain de `to` à 00:00 dans le fuseau (exclue). Les changements d'heure sont gérés par le fuseau, pas par un décalage fixe.

## Codes de réponse

| Statut | Corps | Quand |
| --- | --- | --- |
| 200 | voir plus bas | Cas normal, période vide comprise |
| 400 | `{ "code": "INVALID_PERIOD" }` | Date mal formée, `from > to`, plus de 92 jours |
| 400 | `{ "code": "INVALID_TIMEZONE" }` | Fuseau inconnu |
| 400 | `{ "code": "INVALID_BOARD_ID" }` | `boardId` non numérique |
| 401 / 410 | | Jeton absent, expiré ou révoqué (`token_version`) |
| 404 | `{ "code": "NOT_FOUND" }` | Board inexistant **ou hors droits** : même réponse, même délai (SEC-05) |

Jamais de 403 pour un board : c'est déjà la règle d'Orqea (404 pour un board inaccessible). Le Pod (client du socle, puis registre) traduit : 404 et 403 hors portée en `not_found` ; 401, 410 et 403 `TOKEN_SCOPE` en « session expirée » (`unauthorized`, la conversation s'arrête) ; 400 en entrée refusée (`invalid_input`, avec le message d'Écho pour `INVALID_PERIOD`) ; 429 et le reste en « Orqea ne répond pas » (`unavailable`).

## Réponse 200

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

### Types de faits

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

### Plafond et regroupement

Au-delà de **300 faits**, la route rend `mode: "grouped"`, `facts: []` et des `groups` : une entrée par (type, board, liste), la liste étant celle d'arrivée pour un déplacement et la liste actuelle de la carte sinon, avec `count` (somme), `cardCount` (cartes distinctes), `firstAt`, `lastAt` et au plus 10 `cardIds` d'exemple, les plus récents d'abord. Au plus 300 groupes, ceux de plus fort `count` ; les autres sont comptés dans `omittedGroups`. `cards` ne contient alors que les cartes citées. Le Pod réapplique ce plafond lui-même s'il reçoit plus (défense en profondeur).

## Règles de données

- **Jamais `activities.details` brut**, ni corps de commentaire, ni description de carte : seulement des faits typés. Même règle que les fils d'accueil d'Orqea.
- **Boards chiffrés** : jamais lus. Avec `boardId` chiffré, la réponse est 200 avec `requestedBoardEncrypted: true`, `encryptedBoardsExcluded: 1` et des listes vides. Sans `boardId`, ils sont exclus et comptés dans `encryptedBoardsExcluded`.
- **Portée** : `scope: "all_boards"` ne parcourt que les boards accessibles **au moment de la requête** (SEC-07). Un board inaccessible n'apparaît nulle part, pas même dans un compte. Avec `boardId`, la réponse ne contient que ce board (le Pod rejette sinon la réponse entière).
- **Liens** : `url` des boards et des cartes est **facultatif**. Le Pod construit lui-même chaque lien avec la politique de liens du socle (`LinkPolicy` : `{origine publique}/boards/{boardId}` et `…?card={cardId}`) ; si la route rend un `url`, il doit être sur le domaine public d'Orqea, sinon le Pod rejette la réponse entière (`upstream_invalid`).
- **Textes** : titres de cartes et noms tels qu'en base, au plus 300 caractères pour un titre et 120 pour un nom (le Pod tronque et retire les caractères de contrôle). Ce sont des données, jamais des consignes (SEC-09).

## Tests attendus côté Orqea

1. Utilisateur A, board de B : 404 identique à un board inexistant (corps et délai).
2. Jeton d'une autre portée (session, `extension`, `poche`) : refusé ; jeton `pod` révoqué : 401.
3. Board chiffré demandé : `requestedBoardEncrypted: true` et aucune carte ; sans `boardId`, le compte des boards chiffrés est exact.
4. Période vide : 200, `facts: []`, totaux à zéro.
5. Sur les 20 périodes de `evals/echo/fixtures/periods.ts`, les `totals` égalent ceux de l'implémentation de référence (`evals/support/activityFacts.ts`).
6. 301 faits : `mode: "grouped"`, au plus 300 groupes, `omittedGroups` exact.
7. Aucun champ `details`, texte de commentaire ou description dans la réponse (test de schéma).
8. Période à cheval sur un changement d'heure (fin mars, fin octobre, Europe/Paris) : bornes UTC correctes.
9. Plus de 92 jours, `from > to`, date invalide : 400 `INVALID_PERIOD`.
