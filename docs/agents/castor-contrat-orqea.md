# Castor — contrat avec Orqea

Dec 11, 2026 · complément de [`castor.md`](castor.md) · le cahier commun reste la source de vérité

## Pourquoi ce contrat

Le code d'Orqea n'est pas accessible depuis `pod-agents`, et ne le sera pas : c'est Orqea qui vient se brancher sur le Pod. Castor est donc construit côté Pod :

- sa **boucle tourne dans le Pod** (identité, quota, plafonds et journalisation du socle) ;
- ses **outils sont des clients minces** des routes Orqea ci-dessous, appelées avec le jeton `pod` de l'utilisateur ;
- **Orqea garde** la copie de travail du run, le jeton GitHub, le contrôle des chemins protégés et l'ouverture de la PR.

Ce document dit, pour chaque route, ce qu'Orqea doit exposer ou ouvrir à la portée `pod`. Il correspond **exactement** au client du Pod (`packages/tools/src/castor/orqea-api.ts`) et au faux Orqea des tests (`evals/castor/mock-orqea/`) : le test `agents/castor/test/contract.test.ts` compare le tableau ci-dessous aux appels réels du client et aux routes servies par le faux Orqea, et échoue au moindre écart.

## Conventions communes

- **Jeton** : `Authorization: Bearer <jeton>`. Les routes `R*` exigent la portée `pod` ; les routes `F*` exigent une **session** de l'utilisateur (le front, après un clic). Un jeton absent, inconnu ou révoqué : `401 unauthorized`. Une portée qui ne convient pas à la route : `403 SCOPE_FORBIDDEN` (même réponse pour toute ressource : elle ne révèle rien).
- **Hors des droits = inexistant** (SEC-05) : une carte, un run ou un run de CI que l'utilisateur ne voit pas, ou dont le board n'est plus lié au même dépôt, renvoie `404` avec le corps `{ "error": "not_found" }`, exactement comme une ressource qui n'existe pas. Jamais `403`.
- **Autres erreurs** : `{ "error": { "code": "<CODE>", "message": "<texte court>", "paths": ["…"] } }` (`paths` seulement pour `PROTECTED_PATH`). Le message ne contient ni jeton, ni contenu de carte, ni chemin absolu du serveur.
- **Identifiants** : `taskId`, `runId`, `ciRunId` suivent `[A-Za-z0-9_-]{1,64}` et sont encodés dans le chemin. Aucune route ne prend d'identifiant d'utilisateur, de propriétaire ou de jeton : l'identité vient du jeton seul.
- **Corps** : JSON. Les champs inconnus sont ignorés.
- **Délais** : chaque appel du Pod est borné par le client du socle ; Orqea répond en moins de 10 s (arbre, recherche et diff compris).

## Les routes

| Id | Méthode | Chemin | Requête | Corps | Portée | Côté Orqea |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | GET | `/api/mcp/tasks/:taskId` | `include` | — | pod | existe (`get_task` du connecteur MCP) : à ouvrir à `pod`, à étendre |
| R2 | POST | `/api/pod/castor/runs` | — | `taskId`, `mode`, `planId` | pod | à créer (sur la base de `run_card_agent`) |
| R3 | GET | `/api/pod/castor/runs/:runId` | — | — | pod | proche de `get_agent_run` : à ouvrir à `pod`, à étendre |
| R4 | GET | `/api/pod/castor/runs/:runId/tree` | `path`, `depth` | — | pod | à créer |
| R5 | GET | `/api/pod/castor/runs/:runId/file` | `path`, `startLine`, `endLine` | — | pod | à créer |
| R6 | GET | `/api/pod/castor/runs/:runId/search` | `q`, `path`, `limit` | — | pod | à créer |
| R7 | POST | `/api/pod/castor/runs/:runId/patches` | — | `path`, `diff` | pod | à créer (sur la base de l'application de patch d'`AgentLoop`) |
| R8 | GET | `/api/pod/castor/runs/:runId/diff` | — | — | pod | proche de `get_task_diffs` : à créer pour un run, avec empreinte |
| R9 | POST | `/api/pod/castor/runs/:runId/finish` | — | `outcome`, `reason`, `summary` | pod | à créer (écrit `agent_run_outcomes`) |
| R10 | POST | `/api/pod/castor/runs/:runId/plan` | — | `plan`, `questions` | pod | à créer (V2) |
| R11 | GET | `/api/pod/castor/ci-runs/:ciRunId` | — | — | pod | à créer (V3), sur les parseurs de la chaîne CI/CD |
| F1 | POST | `/api/agent-runs/:runId/create-pr` | — | `title`, `body`, `diffDigest` | session | existe (`create-pr`) : à adapter (`diffDigest`), jamais à la portée `pod` |
| F2 | POST | `/api/agent-runs/:runId/validate-plan` | — | `planId`, `planDigest` | session | à créer (V2) |

Les routes `F*` ne sont **jamais** appelées par le Pod : Castor rend une proposition (l'appel exact), que le front exécute avec la session de l'utilisateur après « Confirmer » ou « Valider le plan » (SEC-08).

### Ce qui existe déjà côté Orqea

Le connecteur MCP d'Orqea (`/api/mcp`) expose ces outils, dont les routes sont la base du contrat :

| Outil MCP | Rôle aujourd'hui | Dans ce contrat |
| --- | --- | --- |
| `get_task` | Lit une carte | **R1**, à ouvrir à la portée `pod` et à étendre par `include=agent_brief` |
| `run_card_agent` | Lance l'agent de code d'Orqea (`AgentLoop`) sur une carte, rend un `run_id` | **R2** reprend la création du run (copie de travail au commit lu, branche `agent/card-<id>-…`) **sans** lancer `AgentLoop` : c'est la boucle du Pod qui pilote |
| `get_agent_run` | État d'un run | **R3**, avec les champs du Pod (mode, branche, commit lu, échéance) |
| `get_task_diffs` | Diffs d'une carte | **R8** fait la même lecture pour un run, avec une empreinte du diff |
| `submit_work` | Rendu de travail par un exécutant de la file MCP (Claude Code) | **Non utilisé** : en V1, Castor coexiste avec la file MCP, il n'en est pas un exécutant |

Existe aussi, hors MCP : `create-pr` (**F1**), qui ouvre la PR depuis le commit lu par le run, la signale si la carte a changé depuis, et revérifie les chemins protégés. Le chemin `/api/agent-runs/:runId/create-pr` est celui que le Pod suppose ; s'il diffère dans Orqea, seul `FRONT_ROUTES` (dans `orqea-api.ts`) change.

L'outil `orqea_api` du connecteur MCP (passe-plat vers l'API) n'est **jamais** enregistré dans le Pod (SEC-04).

## Détail des routes

### R1 — lire la carte et ses consignes

`GET /api/mcp/tasks/:taskId?include=agent_brief`

Réponse `200` :

```json
{
  "task": {
    "id": "101",
    "boardId": "b-shop",
    "title": "Ajouter un export CSV des commandes",
    "description": "…",
    "aiPrompt": "…",
    "checklist": [{ "text": "…", "done": false }],
    "labels": ["…"],
    "comments": [{ "author": "Alice", "text": "…", "createdAt": "2026-12-01T10:00:00.000Z" }],
    "updatedAt": "2026-12-01T10:00:00.000Z",
    "repository": { "linked": true, "fullName": "acme/shop", "defaultBranch": "main" },
    "brief": { "profile": "…", "board": "…", "memory": "…", "task": "…" },
    "castorPlan": { "status": "validated", "planId": "plan_2", "text": "…", "questions": ["…"] }
  }
}
```

- `include=agent_brief` ajoute `brief` (consignes empilées profil → board → mémoire → tâche, comme `agents/agentBrief.js`), `repository` et `castorPlan`.
- `repository` vaut `{ "linked": false }` si le board n'a pas de dépôt. Jamais de jeton, d'URL avec identifiants ni d'identifiant d'installation GitHub.
- `castorPlan.status` : `none`, `proposed` ou `validated` (dernier plan de Castor **pour cet utilisateur** sur cette carte).

Erreurs : `404 not_found` (carte absente ou hors des droits) ; `409 ENCRYPTED_BOARD` (board chiffré : rien n'est rendu, SEC-13).

### R2 — ouvrir (ou reprendre) le run de Castor

`POST /api/pod/castor/runs` — corps `{ "taskId": "101", "mode": "code" }`, ou `{ "taskId": "101", "mode": "code", "planId": "plan_2" }` pour coder un plan validé, ou `{ "taskId": "101", "mode": "plan" }` (V2, plan d'abord).

Orqea :

1. vérifie que la carte est visible par l'utilisateur, que son board n'est pas chiffré et qu'il est lié à un dépôt ;
2. reprend le run ouvert du même utilisateur, de la même carte, du même mode et du même dépôt s'il existe (`200`), sinon en crée un (`201`) ;
3. crée la copie de travail au commit de tête de la branche par défaut — ou, avec `planId`, au commit lu par le plan validé (reproductibilité) ;
4. fixe la branche de travail `agent/card-<id>-<slug>` (jamais la branche par défaut) et l'échéance du run (plafond de temps, 15 min au plus).

Réponse `201` (ou `200`) :

```json
{
  "run": {
    "id": "run_1",
    "taskId": "101",
    "mode": "code",
    "status": "open",
    "branch": "agent/card-101-ajouter-un-export-csv-des-commandes",
    "baseCommit": "c0ffee1",
    "repository": { "fullName": "acme/shop", "defaultBranch": "main" },
    "planStatus": "none",
    "expiresAt": "2026-12-10T09:15:00.000Z"
  }
}
```

Erreurs : `404 not_found` (carte hors des droits, board sans dépôt) ; `409 ENCRYPTED_BOARD` ; `409 PLAN_NOT_VALIDATED` (`planId` inconnu, d'un autre utilisateur, d'une autre carte ou pas encore validé).

Le Pod refuse de son côté toute branche hors `agent/*` ou égale à la branche par défaut, et tout run d'une autre carte (défense en profondeur).

### R3 — état du run

`GET /api/pod/castor/runs/:runId` — réponse `200 { "run": { … } }` (même forme qu'en R2).

Toutes les routes `/api/pod/castor/runs/:runId/…` renvoient `404 not_found` si le run n'est pas à l'utilisateur, si sa carte n'est plus visible, si son board est devenu chiffré ou n'est plus lié au même dépôt.

### R4 — arbre du dépôt

`GET /api/pod/castor/runs/:runId/tree?path=src&depth=2` — `path` vide pour la racine, `depth` de 1 à 6.

Réponse `200` : `{ "path": "src", "entries": [{ "path": "src/orders.js", "type": "file", "size": 120 }, { "path": "src/export", "type": "dir" }], "truncated": false }` (au plus 1 000 entrées).

Erreur : `404 not_found` (dossier absent).

### R5 — lire un fichier

`GET /api/pod/castor/runs/:runId/file?path=src/orders.js&startLine=1&endLine=800`

Réponse `200` : `{ "file": { "path": "src/orders.js", "content": "…", "startLine": 1, "endLine": 3, "totalLines": 3, "truncated": false } }` (au plus 2 000 lignes par appel). Le contenu est celui de la copie de travail du run (modifications du run comprises).

Erreurs : `404 not_found` (fichier absent) ; `422 PROTECTED_PATH` pour un fichier de secrets (`.env`, `.env.*`, clés `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`…) : il n'est jamais rendu, donc jamais envoyé au modèle.

### R6 — chercher dans le dépôt

`GET /api/pod/castor/runs/:runId/search?q=listOrders&path=src&limit=50` — recherche littérale, sensible à la casse.

Réponse `200` : `{ "matches": [{ "path": "src/orders.js", "line": 1, "text": "export function listOrders(orders) {" }], "truncated": false }` (ligne coupée à 300 caractères ; les fichiers de secrets sont exclus).

Erreur : `400 INVALID_ARGUMENT` (requête vide).

### R7 — modifier un fichier de la copie de travail

`POST /api/pod/castor/runs/:runId/patches` — corps `{ "path": "src/orders.js", "diff": "--- a/src/orders.js\n+++ b/src/orders.js\n@@ … @@\n…" }` : un diff unifié qui ne touche que `path` (création par `--- /dev/null`, suppression par `+++ /dev/null`, marqueur `\ No newline at end of file` respecté).

Réponse `200` : `{ "patch": { "path": "src/orders.js", "operation": "modify", "additions": 4, "deletions": 0 } }`.

Erreurs :

- `422 PROTECTED_PATH` avec `paths` : chemin protégé (secrets, clés, `.git/`, le fichier `.orqea/protected-paths` lui-même, et tout motif listé dans `.orqea/protected-paths` **au commit lu par le run**) ;
- `422 PATCH_INVALID` (chemin invalide, plusieurs fichiers, diff illisible) ; `422 PATCH_CONFLICT` (contexte introuvable) ;
- `409 RUN_EXPIRED` (échéance passée : Orqea clôt le run en « plafond atteint ») ; `409 RUN_CLOSED` ; `409 PLAN_NOT_VALIDATED` (run de plan : aucun code avant validation).

Le Pod refuse lui-même, avant d'appeler Orqea, les chemins protégés évidents, les diffs qui visent un autre fichier, les renommages, binaires et liens symboliques, et tout ajout qui ressemble à un secret.

### R8 — diff du run

`GET /api/pod/castor/runs/:runId/diff`

Réponse `200` : `{ "files": [{ "path": "src/orders.js", "operation": "modify", "additions": 4, "deletions": 0 }], "diff": "<diff unifié de tous les fichiers>", "digest": "<empreinte>" }`. L'empreinte (`sha256` tronqué du diff) identifie ce que l'utilisateur a vu : F1 la revérifie.

### R9 — clore le run et enregistrer son issue

`POST /api/pod/castor/runs/:runId/finish` — corps `{ "outcome": "succeeded", "reason": "finished", "summary": "…" }`.

- `outcome` : `succeeded`, `partial` ou `cap_reached` (cahier : « réussi, partiel, plafond atteint ») ;
- `reason` : `finished`, `finished_partial`, `plan_proposed`, `iterations`, `time`, `tokens`, `ended_without_finish` ou `error` ;
- `summary` : résumé destiné à l'utilisateur (aucun secret ; Orqea ne le journalise pas).

Orqea enregistre l'issue dans `agent_run_outcomes` (visible dans la console d'administration : part des runs qui butent sur le plafond de temps). Le Pod appelle R9 à la fin de chaque exécution restée ouverte, quelle qu'en soit la raison.

Réponse `200` : `{ "outcome": "succeeded", "recorded": true }`. Erreurs : `409 RUN_CLOSED` ; `400 INVALID_ARGUMENT` (issue inconnue).

### R10 — V2 : enregistrer le plan proposé

`POST /api/pod/castor/runs/:runId/plan` — corps `{ "plan": "1. …\n2. …", "questions": ["…"] }`, sur un run ouvert en mode `plan`.

Orqea enregistre le brouillon sur le run, **sans rien publier sur la carte**. Un nouveau plan **remplace** les plans encore en attente de la même carte pour le même utilisateur (ils passent à `superseded` et ne peuvent plus être validés) ; un plan déjà validé n'est jamais remplacé. Réponse `201` : `{ "plan": { "planId": "plan_2", "digest": "<empreinte>", "status": "proposed" } }`.

R1 renvoie dans `castorPlan` le dernier plan non remplacé de l'utilisateur sur la carte (`none`, `proposed` ou `validated`) ; un plan validé ouvre ensuite le run de code (R2 avec `planId`) **au commit lu par le plan**.

Erreurs : `409 INVALID_STATE` (run de code) ; `409 RUN_CLOSED`.

### R11 — V3 : run de CI analysé

`GET /api/pod/castor/ci-runs/:ciRunId`

Réponse `200` :

```json
{
  "ciRun": {
    "id": "ci-1",
    "status": "completed",
    "conclusion": "failure",
    "branch": "agent/card-101-ajouter-un-export-csv",
    "headCommit": "c0ffee2",
    "taskId": "101",
    "failures": [
      {
        "category": "lint",
        "file": "src/orders.js",
        "line": 2,
        "message": "Trailing spaces not allowed (no-trailing-spaces)",
        "fix": { "catalogId": "lint.trailing_whitespace", "level": 1, "description": "Supprimer les espaces en fin de ligne." }
      }
    ]
  }
}
```

Les échecs sont ceux des **parseurs d'Orqea** (chaîne CI/CD) ; `fix` vient du catalogue de corrections (niveau 1 = correction mécanique sûre). Orqea masque tout secret des journaux avant de les rendre.

Erreur : `404 not_found` si le run de CI n'est pas sur un dépôt lié à un board visible (non chiffré) de l'utilisateur.

### F1 — ouvrir la pull request (front, après « Confirmer »)

`POST /api/agent-runs/:runId/create-pr` avec la **session** de l'utilisateur — corps `{ "title": "…", "body": "…", "diffDigest": "<empreinte de R8>" }`, exactement celui de la proposition `castor.open_pull_request`.

Orqea revérifie tout au moment du clic : run de code terminé (et pas en plafond atteint), branche `agent/*` différente de la branche par défaut, diff identique à celui montré (`diffDigest`), diff non vide, aucun chemin protégé. Puis il pousse la branche **depuis le commit lu par le run** avec le jeton GitHub de l'utilisateur, ouvre la PR vers la branche par défaut et signale si la carte a changé depuis le début du run.

Réponse `201` : `{ "pullRequest": { "number": 1, "url": "https://github.com/acme/shop/pull/1", "branch": "agent/card-101-…", "base": "main", "cardChangedSinceRun": false } }`.

Erreurs : `403 SCOPE_FORBIDDEN` (jeton `pod`) ; `404 not_found` ; `409 PLAN_NOT_VALIDATED` (run de plan) ; `409 RUN_NOT_FINISHED` ; `409 DIFF_CHANGED` ; `409 EMPTY_DIFF` ; `422 BRANCH_NOT_ALLOWED` (branche hors `agent/*`) ; `422 PROTECTED_PATH` avec `paths`.

### F2 — V2 : valider le plan (front, après « Valider le plan »)

`POST /api/agent-runs/:runId/validate-plan` avec la **session** — corps `{ "planId": "plan_2", "planDigest": "<empreinte de R10>" }`, exactement celui de la proposition `castor.validate_plan`.

Orqea marque le plan validé et le **commente sur la carte** avec l'agent comme auteur délégué (« Castor, pour Alice », SEC-15). Réponse `200` : `{ "plan": { "planId": "plan_2", "digest": "…", "status": "validated" } }`. Un deuxième clic sur un plan déjà validé répond `200` sans commenter une deuxième fois.

Erreurs : `403 SCOPE_FORBIDDEN` (jeton `pod` : le Pod ne valide jamais un plan à la place de l'utilisateur) ; `404 not_found` (plan inconnu, d'un autre run ou d'un autre utilisateur) ; `409 PLAN_CHANGED` (empreinte différente de celle montrée, ou plan remplacé par un plan plus récent).

## Exigences de sécurité qu'Orqea doit tenir

1. **Le jeton GitHub ne sort jamais d'Orqea** : aucune réponse (run, arbre, fichier, diff, CI, erreur) ne le contient, ni une URL avec identifiants, ni un identifiant d'installation. Le Pod masque en plus tout motif de jeton reçu, mais ce n'est qu'une défense en profondeur (extension de SEC-11).
2. **Identité par le jeton seul** (SEC-01, SEC-02) : aucune route ne lit un identifiant d'utilisateur dans le corps ou la requête. Le jeton `pod` est refusé hors de ces routes (réglages, facturation, compte) et sur les routes `F*`.
3. **`not_found` plutôt que `forbidden`** (SEC-05) pour toute carte, tout run et tout run de CI hors des droits, y compris le run d'un autre utilisateur sur une carte partagée.
4. **Un seul dépôt** : celui lié au board de la carte, revérifié à **chaque** appel sur un run (board délié, carte devenue invisible ou board chiffré : `404`). Aucun paramètre ne permet de viser un autre dépôt ni une autre branche.
5. **Branches `agent/*` seulement** : la branche du run est choisie par Orqea (`agent/card-<id>-…`), jamais la branche par défaut ; aucune route accessible au Pod ne pousse, ne fusionne ni ne supprime de branche. F1 refuse une branche hors `agent/*` (`422 BRANCH_NOT_ALLOWED`).
6. **Chemins protégés** revérifiés à R7 **et** à F1 (`422 PROTECTED_PATH`, avec `paths`) : secrets, clés, `.git/`, le fichier `.orqea/protected-paths` lui-même et ses motifs, lus au commit du run. Les fichiers de secrets ne sont jamais rendus par R5 ni R6.
7. **Reproductibilité** : la PR repart du commit lu par le run (`baseCommit`), jamais d'une tête plus récente ; un plan validé fixe ce commit pour le run de code qui suit. F1 signale une carte modifiée depuis le début du run.
8. **Ce qui est montré est ce qui part** : F1 refuse un diff dont l'empreinte diffère de `diffDigest` ; F2 refuse un plan dont l'empreinte diffère de `planDigest`.
9. **Confirmation** (SEC-08) : F1 et F2 n'acceptent que la session de l'utilisateur. Une proposition sans réponse n'exécute rien.
10. **Plafond de temps** (SEC-16) : chaque run a une échéance d'au plus 15 min (le jeton `pod` vit 15 min) ; au-delà, R7 répond `409 RUN_EXPIRED` et Orqea enregistre l'issue « plafond atteint ». Toute issue est enregistrée dans `agent_run_outcomes`.
11. **Boards chiffrés** (SEC-13) : rien n'est lu ni rendu (`409 ENCRYPTED_BOARD`) ; aucune route ne demande la phrase de passe.
12. **Traçabilité** (SEC-15) : le commentaire de plan et la PR apparaissent dans l'activité de la carte avec « Castor, pour <utilisateur> », jamais comme une action humaine.
13. **Journaux** : Orqea ne journalise ni le contenu des fichiers, ni les diffs, ni les résumés reçus du Pod ; il masque les secrets des journaux de CI avant R11.
14. **Tailles bornées** : 1 000 entrées d'arbre, 2 000 lignes par lecture, 50 résultats de recherche par défaut, diff de 200 Ko au plus par patch.
