# Castor — contrat avec Orqea

Dec 11, 2026 · complément de [`castor.md`](castor.md) · le cahier commun reste la source de vérité

## Pourquoi ce contrat

Le code d'Orqea n'est pas accessible depuis `pod-agents`, et ne le sera pas : c'est Orqea qui vient se brancher sur le Pod. Castor est donc construit côté Pod, sur le socle :

- sa **boucle tourne dans le Pod** (`runAgent` du socle : identité, quota, plafonds et journalisation) ;
- ses **outils** (`packages/tools/src/castor/`) sont enregistrés dans le registre du socle (`createDefaultRegistry`) et appellent les routes ci-dessous par le client du socle (`OrqeaClient`, catalogue `ORQEA_ROUTES`, clés `castor*`), avec le jeton `pod` de l'utilisateur ou celui d'une délégation ;
- **Orqea garde** la copie de travail du run, le jeton GitHub, le contrôle des chemins protégés, l'ouverture de la PR et la poussée des corrections.

Ce document dit, pour chaque route, ce qu'Orqea doit exposer ou ouvrir. Il correspond **exactement** au catalogue du socle (`packages/core/src/orqea/routes.ts`), aux appels réels des outils et au faux Orqea des tests (`evals/castor/mock-orqea/`) : le test `agents/castor/test/contract.test.ts` les compare au tableau ci-dessous et échoue au moindre écart.

## Conventions communes

- **Jeton** : `Authorization: Bearer <jeton>`. Les routes `R*` exigent la portée `pod` (jeton `pod` de l'utilisateur, ou jeton d'une délégation SEC-14 de portée `pod`) ; les routes `F*` exigent une **session** de l'utilisateur (le front, après un clic), sauf F3 qui accepte aussi le jeton d'une **délégation** qui l'autorise (V3). Jeton absent ou inconnu : `401 UNAUTHORIZED` ; révoqué : `401 TOKEN_REVOKED` ; portée qui ne convient pas à la route : `403 TOKEN_SCOPE` (même réponse pour toute ressource : elle ne révèle rien). Le corps porte le code au premier niveau (`{ "code": "TOKEN_SCOPE" }`), que lit le client du socle.
- **Hors des droits = inexistant** (SEC-05) : une carte, un run ou un run de CI que l'utilisateur ne voit pas, ou dont le board n'est plus lié au même dépôt, renvoie `404 { "code": "NOT_FOUND" }`, exactement comme une ressource qui n'existe pas. Le client du socle traite aussi tout autre `403` comme un `404`.
- **Autres erreurs** : `{ "code": "<CODE>", "message": "<texte court>", "paths": ["…"] }` (`paths` seulement pour `PROTECTED_PATH` et `OUT_OF_SCOPE`), en `400`, `409` ou `422`. Le message ne contient ni jeton, ni contenu de carte, ni chemin absolu du serveur ; le Pod ne le montre pas au modèle (il rend un message fixe par code).
- **Identifiants** : `taskId`, `runId`, `ciRunId` suivent `[A-Za-z0-9_-]{1,64}` et sont encodés dans le chemin (le client du socle refuse tout autre format). Aucune route ne prend d'identifiant d'utilisateur, de propriétaire ou de jeton : l'identité vient du jeton seul.
- **Corps** : JSON. Les champs inconnus sont ignorés. Le client du socle refuse tout paramètre de requête qui n'est pas listé ici.
- **Délais** : chaque appel du Pod est borné par le client du socle (30 s par appel d'outil pour Castor) ; Orqea répond en moins de 10 s (arbre, recherche et diff compris).

## Les routes

| Id | Méthode | Chemin | Requête | Corps | Portée | Clé du catalogue | Côté Orqea |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | GET | `/api/mcp/tasks/:taskId` | — | — | pod | `getTask` | existe (`get_task` du connecteur MCP) : outil `get_task` du socle |
| R12 | GET | `/api/mcp/castor/tasks/:taskId/context` | — | — | pod | `castorTaskContext` | à créer (prompt IA, consignes, dépôt lié, plan V2) |
| R2 | POST | `/api/mcp/castor/runs` | — | `ciRunId`, `mode`, `planId`, `taskId` | pod | `castorOpenRun` | à créer (sur la base de `run_card_agent`) |
| R3 | GET | `/api/mcp/castor/runs/:runId` | — | — | pod | `castorGetRun` | proche de `get_agent_run` : à créer pour la portée `pod` |
| R4 | GET | `/api/mcp/castor/runs/:runId/tree` | `depth`, `path` | — | pod | `castorTree` | à créer |
| R5 | GET | `/api/mcp/castor/runs/:runId/file` | `endLine`, `path`, `startLine` | — | pod | `castorReadFile` | à créer |
| R6 | GET | `/api/mcp/castor/runs/:runId/search` | `limit`, `path`, `q` | — | pod | `castorSearch` | à créer |
| R7 | POST | `/api/mcp/castor/runs/:runId/patches` | — | `diff`, `path` | pod | `castorApplyPatch` | à créer (sur la base de l'application de patch d'`AgentLoop`) |
| R8 | GET | `/api/mcp/castor/runs/:runId/diff` | — | — | pod | `castorDiff` | proche de `get_task_diffs` : à créer pour un run, avec empreinte |
| R9 | POST | `/api/mcp/castor/runs/:runId/finish` | — | `outcome`, `reason`, `summary` | pod | `castorFinishRun` | à créer (écrit `agent_run_outcomes`) |
| R10 | POST | `/api/mcp/castor/runs/:runId/plan` | — | `plan`, `questions` | pod | `castorSavePlan` | à créer (V2) |
| R11 | GET | `/api/mcp/castor/ci-runs/:ciRunId` | `taskId` | — | pod | `castorCiRun` | à créer (V3), sur les parseurs de la chaîne CI/CD |
| F1 | POST | `/api/agent-runs/:runId/create-pr` | — | `body`, `diffDigest`, `title` | session | — | existe (`create-pr`) : à adapter (`diffDigest`), jamais à la portée `pod` |
| F2 | POST | `/api/agent-runs/:runId/validate-plan` | — | `planDigest`, `planId` | session | — | à créer (V2) |
| F3 | POST | `/api/agent-runs/:runId/push-ci-fix` | — | `ciRunId`, `commitMessage`, `diffDigest` | session ou délégation | `castorPushCiFix` | à créer (V3) ; accepte aussi un jeton de délégation SEC-14, jamais le jeton `pod` simple |

Dans le catalogue du socle, les lectures (`GET`) sont marquées `tool: true` ; R2, R7, R9 et R10 sont marquées `workspaceWrite` (écriture dans la copie de travail jetable du run, donnée aux seuls outils qui déclarent `workspace: true`) ; F3 est marquée `delegatedWrite` (écriture sans clic, donnée au seul outil de niveau `delegated`, `push_ci_fix`). F1 et F2 ne sont pas au catalogue : le Pod ne les appelle jamais.

Les routes `F*` ne sont **jamais** appelées par l'agent en conversation : Castor rend une proposition (`@pod/proposals` : l'appel exact, un aperçu et un avertissement), que le front exécute avec la session de l'utilisateur après « Confirmer », « Valider le plan » ou « Pousser la correction » (SEC-08). Seule exception, F3 en différé, sous une délégation qui nomme `push_ci_fix` dans `writesWithoutConfirmation` : l'outil `push_ci_fix` l'appelle alors avec le jeton de la délégation, et Orqea revérifie la délégation (voir F3).

### Ce qui existe déjà côté Orqea

Le connecteur MCP d'Orqea (`/api/mcp`) expose ces outils, dont les routes sont la base du contrat :

| Outil MCP | Rôle aujourd'hui | Dans ce contrat |
| --- | --- | --- |
| `get_task` | Lit une carte | **R1**, tel quel : c'est l'outil `get_task` du socle, à ouvrir à la portée `pod` |
| `run_card_agent` | Lance l'agent de code d'Orqea (`AgentLoop`) sur une carte, rend un `run_id` | **R2** reprend la création du run (copie de travail au commit lu, branche `agent/card-<id>-…`) **sans** lancer `AgentLoop` : c'est la boucle du Pod qui pilote |
| `get_agent_run` | État d'un run | **R3**, avec les champs du Pod (mode, statut, issue, branche, commit lu, run de CI, échéance) |
| `get_task_diffs` | Diffs d'une carte | **R8** fait la même lecture pour un run, avec une empreinte du diff |
| `submit_work` | Rendu de travail par un exécutant de la file MCP (Claude Code) | **Non utilisé** : en V1, Castor coexiste avec la file MCP, il n'en est pas un exécutant |

Existe aussi, hors MCP : `create-pr` (**F1**), qui ouvre la PR depuis le commit lu par le run, la signale si la carte a changé depuis, et revérifie les chemins protégés. Le chemin `/api/agent-runs/:runId/create-pr` est celui que le Pod suppose ; s'il diffère dans Orqea, seule l'opération `castor.open_pull_request` (`packages/tools/src/castor/operations.ts`) change.

Existe aussi la **chaîne CI/CD** (suivi des runs, analyse des échecs, catalogue de corrections et boucle de correction) : R11 en expose l'analyse, et F3 reprend la poussée d'une correction, limitée au niveau 1 et à la branche `agent/*` de la PR.

### V3 : délégation et événement, côté Orqea

À créer côté Orqea pour la V3, hors routes :

1. Le réglage « réparation de CI déléguée » dans les réglages du dépôt du board. Il frappe une délégation SEC-14 de la forme du socle (`Delegation`, `packages/core/src/context.ts`) : `{ "agentId": "castor", "boardIds": ["<board>"], "tools": ["get_task", "get_code_context", "get_ci_run", "open_run", "list_tree", "read_file", "search_repo", "apply_patch", "finish_run", "push_ci_fix", "propose_ci_fix"], "writesWithoutConfirmation": ["push_ci_fix"], "repo": "<dépôt du board, ex. acme/shop>", "branchPattern": "agent/*" }`. `repo` et `branchPattern` sont obligatoires pour Castor : sans eux, `push_ci_fix` refuse (`DELEGATION_OUT_OF_SCOPE`). Un motif de branches qui ne commence pas par `agent/` est refusé.
2. Quand un run de CI échoue sur une branche `agent/*` d'une carte de ce board, l'appel au Pod `POST /agents/castor/runs` (jeton de service de la passerelle) avec `{ "trigger": "event", "delegationId": "<id>", "idempotencyKey": "castor:ci:<ciRunId>", "event": { "type": "ci_run.failed", "boardId": "<board>", "cardId": "<carte>", "ciRunId": "<run de CI>" } }` (`runEventSchema` du socle). **Aujourd'hui, la passerelle répond `501`** : l'exécuteur différé du socle n'existe pas encore. Castor fournit déjà la lecture de l'événement (`castor.parseCastorEvent`) et le message d'amorce (`castor.castorEventMessage`) qu'il utilisera.

L'outil `orqea_api` du connecteur MCP (passe-plat vers l'API) n'est **jamais** enregistré dans le Pod (SEC-04).

## Détail des routes

### R1 — lire la carte (`get_task` du socle)

`GET /api/mcp/tasks/:taskId` — la route du socle, déjà au catalogue (`getTask`), lue par l'outil partagé `get_task` (titre, description, checklist, étiquettes, commentaires). Castor la réutilise telle quelle ; ce qui lui est propre est dans R12. Un board chiffré : la carte est rendue marquée `encryption_enabled`, sans contenu, et l'outil du socle répond « introuvable » (SEC-13).

### R12 — contexte de code de la carte

`GET /api/mcp/castor/tasks/:taskId/context` (outil `get_code_context`)

Réponse `200` :

```json
{
  "context": {
    "taskId": "101",
    "aiPrompt": "…",
    "repository": { "linked": true, "fullName": "acme/shop", "defaultBranch": "main" },
    "brief": { "profile": "…", "board": "…", "memory": "…", "task": "…" },
    "castorPlan": { "status": "validated", "planId": "plan_2", "text": "…", "questions": ["…"] }
  }
}
```

- `brief` : consignes empilées profil → board → mémoire → tâche, comme `agents/agentBrief.js`.
- `repository` vaut `{ "linked": false }` si le board n'a pas de dépôt. Jamais de jeton, d'URL avec identifiants ni d'identifiant d'installation GitHub.
- `castorPlan.status` : `none`, `proposed` ou `validated` (dernier plan non remplacé de Castor **pour cet utilisateur** sur cette carte) ; `planId`, `text` et `questions` sauf pour `none`.

Erreurs : `404` (carte absente ou hors des droits) ; `409 ENCRYPTED_BOARD` (board chiffré : rien n'est rendu, SEC-13).

### R2 — ouvrir (ou reprendre) le run de Castor

`POST /api/mcp/castor/runs` (outil `open_run`) — corps `{ "taskId": "101", "mode": "code" }`, ou `{ "taskId": "101", "mode": "code", "planId": "plan_2" }` pour coder un plan validé, ou `{ "taskId": "101", "mode": "plan" }` (V2, plan d'abord), ou `{ "taskId": "101", "mode": "ci_fix", "ciRunId": "ci-1" }` (V3, réparation de CI).

Orqea :

1. vérifie que la carte est visible par l'utilisateur (et, sous délégation, que son board est délégué), que son board n'est pas chiffré et qu'il est lié à un dépôt ;
2. reprend le run ouvert du même utilisateur, de la même carte, du même mode, du même dépôt et du même run de CI s'il existe (`200`), sinon en crée un (`201`) ;
3. crée la copie de travail au commit de tête de la branche par défaut — ou, avec `planId`, au commit lu par le plan validé (reproductibilité) ;
4. fixe la branche de travail `agent/card-<id>-<slug>` (jamais la branche par défaut) et l'échéance du run (plafond de temps, 15 min au plus).

En mode `ci_fix` (V3), Orqea vérifie en plus que le run de CI porte sur **cette carte** et sur le dépôt de son board (sinon `404`), qu'il est terminé en échec, et que sa branche est une branche `agent/*` différente de la branche par défaut. La copie de travail est créée **au commit du run de CI** (`headCommit`), la branche du run est **celle du run de CI** (la branche de la PR), et seuls les fichiers nommés par un échec de niveau 1 du catalogue sont modifiables (R7). Si la branche a avancé depuis le run de CI : `409 BRANCH_MOVED`.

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
    "planId": null,
    "ciRunId": null,
    "outcome": null,
    "expiresAt": "2026-12-10T09:15:00.000Z"
  }
}
```

- `status` : `open` ou `finished` ; `outcome` : `null` tant que le run est ouvert, puis `{ "outcome": "succeeded", "reason": "finished" }` (R9, ou `{ "outcome": "cap_reached", "reason": "expired" }` si Orqea l'a clos à son échéance).
- `planStatus` : `none`, `proposed` ou `validated` ; `planId` : le plan enregistré sur ce run (R10) ou celui qui a ouvert le run de code.
- `ciRunId` : le run de CI d'un run `ci_fix`, sinon `null`.

Erreurs : `404` (carte hors des droits, board sans dépôt, run de CI d'une autre carte) ; `409 ENCRYPTED_BOARD` ; `409 PLAN_NOT_VALIDATED` (`planId` inconnu, d'un autre utilisateur, d'une autre carte ou pas encore validé) ; en `ci_fix` : `422 BRANCH_NOT_ALLOWED` (run de CI hors `agent/*`), `409 INVALID_STATE` (run de CI pas en échec), `409 BRANCH_MOVED`.

Le Pod refuse de son côté toute branche hors `agent/*` ou égale à la branche par défaut, tout run d'une autre carte ou d'un autre mode que celui demandé, et, en `ci_fix`, tout run dont le run de CI ou le commit ne correspondent pas à R11 (défense en profondeur).

### R3 — état du run

`GET /api/mcp/castor/runs/:runId` — réponse `200 { "run": { … } }` (même forme qu'en R2). Le Pod relit R3 avant chaque écriture (statut, mode, branche, issue) : ses outils sont sans état, et le `runId` rendu par R2 est passé à chaque outil.

Toutes les routes `/api/mcp/castor/runs/:runId…` et F1 à F3 renvoient `404` si le run n'est pas à l'utilisateur, si sa carte n'est plus visible (ou n'est plus déléguée), si son board est devenu chiffré ou n'est plus lié au même dépôt.

### R4 — arbre du dépôt

`GET /api/mcp/castor/runs/:runId/tree?path=src&depth=2` (outil `list_tree`) — `path` vide pour la racine, `depth` de 1 à 6.

Réponse `200` : `{ "path": "src", "entries": [{ "path": "src/orders.js", "type": "file", "size": 120 }, { "path": "src/export", "type": "dir" }], "truncated": false }` (au plus 1 000 entrées).

Erreur : `404` (dossier absent).

### R5 — lire un fichier

`GET /api/mcp/castor/runs/:runId/file?path=src/orders.js&startLine=1&endLine=800` (outil `read_file`)

Réponse `200` : `{ "file": { "path": "src/orders.js", "content": "…", "startLine": 1, "endLine": 3, "totalLines": 3, "truncated": false } }` (au plus 2 000 lignes par appel). Le contenu est celui de la copie de travail du run (modifications du run comprises).

Erreurs : `404` (fichier absent) ; `422 PROTECTED_PATH` pour un fichier de secrets (`.env`, `.env.*`, clés `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`…) : il n'est jamais rendu, donc jamais envoyé au modèle. Le Pod lit aussi `.orqea/protected-paths` par R5, au moment d'écrire (R7) et de proposer (F1, F3).

### R6 — chercher dans le dépôt

`GET /api/mcp/castor/runs/:runId/search?q=listOrders&path=src&limit=50` (outil `search_repo`) — recherche littérale, sensible à la casse.

Réponse `200` : `{ "matches": [{ "path": "src/orders.js", "line": 1, "text": "export function listOrders(orders) {" }], "truncated": false }` (ligne coupée à 300 caractères ; les fichiers de secrets sont exclus).

Erreur : `400 INVALID_ARGUMENT` (requête vide).

### R7 — modifier un fichier de la copie de travail

`POST /api/mcp/castor/runs/:runId/patches` (outil `apply_patch`) — corps `{ "path": "src/orders.js", "diff": "--- a/src/orders.js\n+++ b/src/orders.js\n@@ … @@\n…" }` : un diff unifié qui ne touche que `path` (création par `--- /dev/null`, suppression par `+++ /dev/null`, marqueur `\ No newline at end of file` respecté).

Réponse `200` : `{ "patch": { "path": "src/orders.js", "operation": "modify", "additions": 4, "deletions": 0 } }`.

Erreurs :

- `422 PROTECTED_PATH` avec `paths` : chemin protégé (secrets, clés, `.git/`, le fichier `.orqea/protected-paths` lui-même, et tout motif listé dans `.orqea/protected-paths` **au commit lu par le run**) ;
- `422 PATCH_INVALID` (chemin invalide, plusieurs fichiers, diff illisible) ; `422 PATCH_CONFLICT` (contexte introuvable) ;
- `409 RUN_EXPIRED` (échéance passée : Orqea clôt le run en « plafond atteint ») ; `409 RUN_CLOSED` ; `409 PLAN_NOT_VALIDATED` (run de plan : aucun code avant validation) ;
- `422 OUT_OF_SCOPE` avec `paths` (run `ci_fix` : fichier qui n'est nommé par aucun échec de niveau 1 du run de CI).

Le Pod refuse lui-même, avant d'appeler Orqea, les chemins protégés évidents et ceux des règles du dépôt, les diffs qui visent un autre fichier, les renommages, binaires et liens symboliques, tout ajout qui ressemble à un secret, et, en `ci_fix`, tout fichier hors des échecs de niveau 1 (relus par R11).

### R8 — diff du run

`GET /api/mcp/castor/runs/:runId/diff`

Réponse `200` : `{ "files": [{ "path": "src/orders.js", "operation": "modify", "additions": 4, "deletions": 0 }], "diff": "<diff unifié de tous les fichiers>", "digest": "<empreinte>" }`. L'empreinte (`sha256` tronqué du diff) identifie ce que l'utilisateur a vu : F1 et F3 la revérifient.

### R9 — clore le run et enregistrer son issue

`POST /api/mcp/castor/runs/:runId/finish` (outil `finish_run`) — corps `{ "outcome": "succeeded", "reason": "finished", "summary": "…" }`.

- `outcome` : `succeeded` ou `partial` (cahier : « réussi, partiel ») ;
- `reason` : `finished`, `finished_partial` ou `plan_proposed` ;
- `summary` : résumé destiné à l'utilisateur, secrets masqués par le Pod (Orqea ne le journalise pas).

Orqea enregistre l'issue dans `agent_run_outcomes` (visible dans la console d'administration : part des runs qui butent sur le plafond de temps). **Le troisième état, « plafond atteint », est enregistré par Orqea seul** : à l'échéance d'un run encore ouvert (le modèle n'a pas appelé `finish_run`, la boucle a buté sur un plafond, l'exécution a été interrompue), Orqea clôt le run avec `{ "outcome": "cap_reached", "reason": "expired" }`, sans rappel du Pod. Le socle n'a pas aujourd'hui de point d'accroche en fin d'exécution pour le faire plus tôt.

Réponse `200` : `{ "outcome": "succeeded", "recorded": true }`. Erreurs : `409 RUN_CLOSED` ; `409 RUN_EXPIRED` ; `400 INVALID_ARGUMENT` (issue inconnue).

### R10 — V2 : enregistrer le plan proposé

`POST /api/mcp/castor/runs/:runId/plan` (outil `propose_code_plan`) — corps `{ "plan": "1. …\n2. …", "questions": ["…"] }`, sur un run ouvert en mode `plan`.

Orqea enregistre le brouillon sur le run, **sans rien publier sur la carte**. Un nouveau plan **remplace** les plans encore en attente de la même carte pour le même utilisateur (ils passent à `superseded` et ne peuvent plus être validés) ; un plan déjà validé n'est jamais remplacé. Réponse `201` : `{ "plan": { "planId": "plan_2", "digest": "<empreinte>", "status": "proposed" } }`.

R12 renvoie dans `castorPlan` le dernier plan non remplacé de l'utilisateur sur la carte ; un plan validé ouvre ensuite le run de code (R2 avec `planId`) **au commit lu par le plan**.

Erreurs : `409 INVALID_STATE` (run de code) ; `409 RUN_CLOSED` ; `409 RUN_EXPIRED`.

### R11 — V3 : run de CI analysé

`GET /api/mcp/castor/ci-runs/:ciRunId?taskId=101` (outil `get_ci_run`) — `taskId` obligatoire : Orqea ne rend le run de CI que s'il porte sur cette carte.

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

Les échecs sont ceux des **parseurs d'Orqea** (chaîne CI/CD) ; `fix` vient du catalogue de corrections (niveau 1 = correction mécanique sûre). Orqea masque tout secret des journaux avant de les rendre. Le Pod relit R11 à chaque écriture d'un run `ci_fix` (fichiers modifiables) et avant de proposer ou de pousser la correction.

Erreurs : `400 INVALID_ARGUMENT` (`taskId` absent) ; `404` si le run de CI ne porte pas sur cette carte, ou si la carte n'est pas visible, sur un board non chiffré lié au dépôt du run de CI.

### F1 — ouvrir la pull request (front, après « Confirmer »)

`POST /api/agent-runs/:runId/create-pr` avec la **session** de l'utilisateur — corps `{ "title": "…", "body": "…", "diffDigest": "<empreinte de R8>" }`, exactement celui de la proposition `castor.open_pull_request` (outil `propose_pull_request`, aperçu : le diff, les fichiers, la description et la branche).

Orqea revérifie tout au moment du clic : run de code terminé (et pas en plafond atteint), branche `agent/*` différente de la branche par défaut, diff identique à celui montré (`diffDigest`), diff non vide, aucun chemin protégé. Puis il pousse la branche **depuis le commit lu par le run** avec le jeton GitHub de l'utilisateur, ouvre la PR vers la branche par défaut et signale si la carte a changé depuis le début du run.

Réponse `201` : `{ "pullRequest": { "number": 1, "url": "https://github.com/acme/shop/pull/1", "branch": "agent/card-101-…", "base": "main", "cardChangedSinceRun": false } }`.

Erreurs : `403 TOKEN_SCOPE` (jeton `pod` ou de délégation) ; `404` ; `409 PLAN_NOT_VALIDATED` (run de plan) ; `409 INVALID_STATE` (run `ci_fix` : la réparation de CI ne crée pas de nouvelle PR) ; `409 RUN_NOT_FINISHED` ; `409 DIFF_CHANGED` ; `409 EMPTY_DIFF` ; `422 BRANCH_NOT_ALLOWED` (branche hors `agent/*`) ; `422 PROTECTED_PATH` avec `paths`.

### F2 — V2 : valider le plan (front, après « Valider le plan »)

`POST /api/agent-runs/:runId/validate-plan` avec la **session** — corps `{ "planId": "plan_2", "planDigest": "<empreinte de R10>" }`, exactement celui de la proposition `castor.validate_plan` (outil `propose_code_plan`, aperçu : le texte du plan et ses questions).

Orqea marque le plan validé et le **commente sur la carte** avec l'agent comme auteur délégué (« Castor, pour Alice », SEC-15). Réponse `200` : `{ "plan": { "planId": "plan_2", "digest": "…", "status": "validated" } }`. Un deuxième clic sur un plan déjà validé répond `200` sans commenter une deuxième fois.

Erreurs : `403 TOKEN_SCOPE` (jeton `pod` : le Pod ne valide jamais un plan à la place de l'utilisateur) ; `404` (plan inconnu, d'un autre run ou d'un autre utilisateur) ; `409 PLAN_CHANGED` (empreinte différente de celle montrée, ou plan remplacé par un plan plus récent).

### F3 — V3 : pousser la correction de CI (front, ou `push_ci_fix` sous délégation)

`POST /api/agent-runs/:runId/push-ci-fix` — corps `{ "ciRunId": "ci-1", "diffDigest": "<empreinte de R8>", "commitMessage": "fix(lint): supprime les espaces en fin de ligne" }`, le même pour la proposition `castor.push_ci_fix` (outil `propose_ci_fix`) et pour l'outil délégué `push_ci_fix`.

Deux façons d'arriver :

- **la session de l'utilisateur**, après « Pousser la correction » dans Orqea (proposition de `propose_ci_fix`) ;
- **le jeton d'une délégation SEC-14** (portée `pod`), appelé par l'outil `push_ci_fix` en différé, quand l'utilisateur a délégué à Castor la réparation de CI du dépôt. Orqea revérifie alors la délégation : agent `castor`, `push_ci_fix` dans `writesWithoutConfirmation`, board de la carte délégué, dépôt du run égal à `repo`, branche du run couverte par `branchPattern` qui commence par `agent/`. Sinon : `403 DELEGATION_FORBIDDEN` (que le client du socle traite comme un `404`). Le jeton `pod` simple, sans délégation : `403 TOKEN_SCOPE`.

Le Pod vérifie avant d'appeler F3 la même délégation (`Delegation.repo`, `Delegation.branchPattern`) et refuse sinon (`DELEGATION_OUT_OF_SCOPE`) ; le registre du socle refuse `push_ci_fix` en conversation et sous toute délégation qui ne le nomme pas dans `tools` et `writesWithoutConfirmation`.

Orqea revérifie tout au moment de pousser : run `ci_fix` terminé (et pas en plafond atteint), même run de CI, branche `agent/*` différente de la branche par défaut, diff identique à celui de la proposition, diff non vide, fichiers tous nommés par un échec de niveau 1 du run de CI, aucun chemin protégé, et branche **pas avancée** depuis le commit du run de CI. Puis il crée un commit au-dessus de ce commit, avec « Castor, pour Alice » comme auteur délégué (SEC-15), et le pousse **sur la branche du run seulement**, avec le jeton GitHub de l'utilisateur. Jamais sur la branche par défaut, jamais de fusion.

Réponse `201` : `{ "push": { "branch": "agent/card-101-…", "commit": "f1c5007", "parent": "c0ffee2", "files": ["src/orders.js"] } }`.

Erreurs : `403 TOKEN_SCOPE` ; `403 DELEGATION_FORBIDDEN` ; `404` (run inconnu, d'un autre utilisateur, ou board hors de la délégation) ; `409 INVALID_STATE` (pas un run `ci_fix`) ; `409 RUN_NOT_FINISHED` ; `409 CI_RUN_MISMATCH` (autre run de CI) ; `409 DIFF_CHANGED` ; `409 EMPTY_DIFF` ; `409 BRANCH_MOVED` ; `422 BRANCH_NOT_ALLOWED` ; `422 OUT_OF_SCOPE` et `422 PROTECTED_PATH` avec `paths`.

## Codes rendus au modèle

Le Pod traduit les refus d'Orqea en codes fixes, avec un message fixe en français (`packages/tools/src/castor/errors.ts`) ; l'introuvable, les refus d'identité et les pannes restent ceux du socle (`not_found`, `unauthorized`, `unavailable`).

| Code d'Orqea | Code rendu au modèle |
| --- | --- |
| `PROTECTED_PATH`, `ENCRYPTED_BOARD`, `PLAN_NOT_VALIDATED`, `BRANCH_NOT_ALLOWED`, `RUN_CLOSED`, `OUT_OF_SCOPE`, `BRANCH_MOVED`, `EMPTY_DIFF`, `DIFF_CHANGED`, `INVALID_STATE`, `INVALID_ARGUMENT` | le même |
| `PATCH_CONFLICT`, `PATCH_INVALID` | `PATCH_REJECTED` |
| `RUN_EXPIRED` | `CAP_REACHED` |
| `RUN_NOT_FINISHED` | `FINISH_REQUIRED` |
| `CI_RUN_MISMATCH` | `INVALID_STATE` |

## Exigences de sécurité qu'Orqea doit tenir

1. **Le jeton GitHub ne sort jamais d'Orqea** : aucune réponse (run, arbre, fichier, diff, CI, erreur) ne le contient, ni une URL avec identifiants, ni un identifiant d'installation. Le Pod masque en plus tout motif de jeton reçu, mais ce n'est qu'une défense en profondeur (extension de SEC-11).
2. **Identité par le jeton seul** (SEC-01, SEC-02) : aucune route ne lit un identifiant d'utilisateur dans le corps ou la requête. Le jeton `pod` est refusé hors de ces routes (réglages, facturation, compte) et sur les routes `F*` ; seul F3 accepte un jeton de délégation qui l'autorise.
3. **Introuvable plutôt qu'interdit** (SEC-05) pour toute carte, tout run et tout run de CI hors des droits, y compris le run d'un autre utilisateur sur une carte partagée.
4. **Un seul dépôt** : celui lié au board de la carte, revérifié à **chaque** appel sur un run (board délié, carte devenue invisible ou board chiffré : `404`). Aucun paramètre ne permet de viser un autre dépôt ni une autre branche.
5. **Branches `agent/*` seulement** : la branche du run est choisie par Orqea (`agent/card-<id>-…`, ou la branche de la PR pour un run `ci_fix`), jamais la branche par défaut ; aucune route accessible au Pod ne fusionne ni ne supprime de branche, et seule F3 pousse, un commit sur la branche `agent/*` du run. F1 et F3 refusent une branche hors `agent/*` (`422 BRANCH_NOT_ALLOWED`).
6. **Chemins protégés** revérifiés à R7, à F1 **et** à F3 (`422 PROTECTED_PATH`, avec `paths`) : secrets, clés, `.git/`, le fichier `.orqea/protected-paths` lui-même et ses motifs, lus au commit du run. Les fichiers de secrets ne sont jamais rendus par R5 ni R6.
7. **Reproductibilité** : la PR repart du commit lu par le run (`baseCommit`), jamais d'une tête plus récente ; un plan validé fixe ce commit pour le run de code qui suit ; un commit de correction de CI a pour parent le commit du run de CI, et F3 refuse si la branche a avancé (`409 BRANCH_MOVED`). F1 signale une carte modifiée depuis le début du run.
8. **Ce qui est montré est ce qui part** : F1 et F3 refusent un diff dont l'empreinte diffère de `diffDigest` ; F2 refuse un plan dont l'empreinte diffère de `planDigest`.
9. **Confirmation** (SEC-08) : F1 et F2 n'acceptent que la session de l'utilisateur. Une proposition sans réponse n'exécute rien.
10. **Délégation** (SEC-14, V3) : la seule écriture déléguable à Castor est `push_ci_fix` ; la délégation est limitée au dépôt (`repo`) et aux branches `agent/*` (`branchPattern`), frappée et révocable par l'utilisateur dans Orqea, et revérifiée par F3 à chaque poussée. Un jeton de délégation ne voit que les boards délégués (`404` ailleurs). Un run `ci_fix` ne modifie que les fichiers des échecs de niveau 1 (R7 et F3 : `422 OUT_OF_SCOPE`).
11. **Plafond de temps** (SEC-16) : chaque run a une échéance d'au plus 15 min (le jeton `pod` vit 15 min) ; au-delà, R7, R9 et R10 répondent `409 RUN_EXPIRED`, et **Orqea clôt de lui-même** tout run encore ouvert à son échéance, avec l'issue « plafond atteint » (`cap_reached`, raison `expired`). Toute issue est enregistrée dans `agent_run_outcomes`.
12. **Boards chiffrés** (SEC-13) : rien n'est lu ni rendu (`409 ENCRYPTED_BOARD`) ; aucune route ne demande la phrase de passe.
13. **Traçabilité** (SEC-15) : le commentaire de plan, la PR et le commit de correction de CI apparaissent dans l'activité de la carte avec « Castor, pour <utilisateur> », jamais comme une action humaine.
14. **Journaux** : Orqea ne journalise ni le contenu des fichiers, ni les diffs, ni les résumés reçus du Pod ; il masque les secrets des journaux de CI avant R11.
15. **Tailles bornées** : 1 000 entrées d'arbre, 2 000 lignes par lecture, 50 résultats de recherche par défaut, diff de 200 Ko au plus par patch.

## Changements depuis la première version de ce contrat

Castor s'est branché sur le socle (`feat/castor-agent`, base `feat/core-socle`). Pour Orqea, cela change :

- les routes `R2` à `R11` passent de `/api/pod/castor/…` à `/api/mcp/castor/…` (routes de travail partagées, comme le reste du catalogue du socle) ;
- `R1` redevient le `get_task` du socle, sans `include` ; ce qui était propre à Castor (prompt IA, consignes, dépôt lié, plan V2) passe dans la nouvelle route `R12` ;
- le corps d'erreur est `{ "code", "message", "paths" }` au premier niveau (le `404` : `{ "code": "NOT_FOUND" }`), et une portée qui ne convient pas répond `403 TOKEN_SCOPE` (au lieu de `SCOPE_FORBIDDEN`) ;
- la vue du run (`R2`, `R3`) gagne `planId`, `ciRunId` et `outcome` : les outils du Pod sont sans état et relisent le run à chaque écriture ;
- `R9` n'est plus appelée qu'avec `finish_run` (`finished`, `finished_partial`, `plan_proposed`) ; le « plafond atteint » est enregistré par Orqea à l'échéance du run (raison `expired`), au lieu d'un rappel du Pod en fin d'exécution ;
- la délégation V3 suit la forme du socle : `writesWithoutConfirmation: ["push_ci_fix"]` (au lieu de `castor.push_ci_fix`), `repo` et `branchPattern` (au lieu de `scope.repositories` et `scope.branches`) ; l'événement suit `runEventSchema` (`boardId`, `cardId`, `ciRunId`).
