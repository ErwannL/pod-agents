# Le socle du Pod : mode d'emploi

Ce document dit comment s'appuyer sur le socle commun (`packages/core`, `packages/tools`,
`packages/proposals`, `gateway/`, `evals/`) pour construire un agent, et quelles valeurs par défaut il prend
là où le cahier des charges ([`cahier-des-charges.md`](cahier-des-charges.md)) laisse une question ouverte.
Le cahier reste la source de vérité ; ce document décrit ce qui est écrit.

## Carte du dépôt

| Dossier | Paquet | Rôle |
| --- | --- | --- |
| `packages/core/` | `@pod/core` | `defineAgent`, `runAgent` (boucle), `UserContext`, garde-fous, liens, journalisation, client Orqea et catalogue des routes, fournisseurs de modèle |
| `packages/core/src/gateway.ts` | `@pod/core/gateway` | `createUserContext`, **réservé à la passerelle et aux tests** (règle ESLint `no-restricted-imports`) |
| `packages/tools/` | `@pod/tools` | Registre d'outils, outils de lecture partagés (`read.ts`), normaliseurs (`normalize.ts`) |
| `packages/proposals/` | `@pod/proposals` | Format d'une action proposée (`propose_*`), pour Kéa V2, Maestro, Écho V2 |
| `gateway/` | `@pod/gateway` | Passerelle Express : jeton `pod`, SSE, conversations, quotas, interrupteurs, effacement |
| `agents/<id>/` | `@pod/agents` | Un dossier par agent : `agent.ts`, `prompt.md`, `test/` |
| `evals/isolation/` | | Cloisonnement sans modèle, commun à tous les outils (bloquant en CI) |
| `evals/support/fakeOrqea.ts` | | Faux serveur Orqea en mémoire (tests et evals) |
| `evals/<id>/` | | Questions de référence et evals avec modèle de chaque agent |

## Commandes

Node 22.18 ou plus exécute le TypeScript directement : il n'y a pas d'étape de build.

| Commande | Effet |
| --- | --- |
| `npm ci` | Installe les dépendances (workspaces npm) |
| `npm run lint` | ESLint sur tout le dépôt |
| `npm run typecheck` | `tsc --noEmit`, typage strict |
| `npm test` | Tous les tests sans modèle (projets vitest `unit` et `isolation`) |
| `npm run test:isolation` | Cloisonnement seul (ce que la CI rend bloquant) |
| `npm run check` | Les trois à la suite |
| `npm run eval:kea` | Evals de Kéa avec un vrai modèle (`evals/kea/*.eval.ts`), sautées sans clé |
| `npm run eval:castor` | Evals de Castor avec un vrai modèle (`evals/castor/castor.eval.ts`), sautées sans clé |
| `npm start` | Démarre la passerelle (`gateway/src/main.ts`) |

Après un échec, relancer seulement ce qui a échoué : `npx vitest run chemin/du/test.ts -t "nom du test"`.

## Déclarer un agent

1. Créer `agents/<id>/agent.ts` (id en minuscules sans accent, aussi nom du dossier) :

   ```ts
   import { defineAgent } from "@pod/core";

   export default defineAgent({
     id: "kea",
     name: "Kéa",                       // nom affiché, avec accents
     model: "auto",                     // résolu comme dans Orqea (voir « Modèle » plus bas)
     recommendedModel: "claude-sonnet-5-5",
     systemPrompt: "./prompt.md",       // relatif au dossier de l'agent
     tools: ["list_my_tasks", "get_task"],
     maxIterations: 8,
     triggers: ["chat"],                // "chat" | "schedule" | "event"
   });
   ```

2. Écrire `agents/<id>/prompt.md`. La boucle y ajoute elle-même un bloc « Contexte de la session » :
   date du jour et fuseau de l'utilisateur, langue de l'interface, et le rappel que les résultats d'outils
   sont des données. **Jamais** l'identité ni le jeton : le modèle ne sait pas pour qui il agit.
3. Écrire les tests sans modèle dans `agents/<id>/test/*.test.ts` (inclus d'office par `vitest.config.ts`).
   Les tests peuvent importer `@pod/core/gateway` ; le code de l'agent, non.

`defineAgent` refuse au démarrage : un id invalide, un outil interdit (`orqea_api`, `http_request`,
`fetch_url`, `sql_query`, `run_sql`), un nom d'outil hors snake_case, un doublon, un déclencheur inconnu,
`maxIterations` hors de 1 à 20. `loadAgentsFromDirectory` (appelé par `@pod/agents`, donc par la passerelle)
vérifie que `agents/<id>/agent.ts` déclare bien l'agent `<id>` et lit le prompt ; la passerelle vérifie
ensuite que chaque outil déclaré existe dans le registre.

Champs facultatifs : `description` (affichée par `GET /agents`), `version`, `effort` (`medium` par
défaut), `dailyLimit` (30 messages par jour et par utilisateur par défaut, surchargé par
`POD_DAILY_LIMIT_<ID>`), `plans` (plans Orqea qui y ont accès ; absent = tous), `limits` (plafonds de
l'exécution), `resultLimits` (garde-fous des résultats d'outils).

Pour un agent différé (voir « Exécutions différées » plus bas) : `toolsByTrigger` (`{ schedule?: [...],
event?: [...] }`, outils de ce déclencheur, qui **remplacent** `tools` pour lui ; `tools` reste la liste du
`chat`) et `runDeferred` (traitement propre à l'agent, sinon la boucle par défaut). `defineAgent` refuse une
clé autre que `schedule`/`event`, un déclencheur absent de `triggers`, une liste vide, et `runDeferred`
sans déclencheur différé. `toolsFor(agent, trigger)` rend la liste effective ; la passerelle vérifie au
démarrage tous les outils de l'agent (`allToolsOf`).

## Déclarer un outil

Un outil vit dans `packages/tools/src/` (`read.ts` pour une lecture partagée, ou un fichier à lui) :

```ts
export const listThings = defineTool({
  name: "list_things",                     // snake_case, verbe d'abord ; `propose_*` pour une écriture proposée
  level: "read",                           // "read" | "propose" | "delegated"
  activity: { fr: "consulte…", en: "is checking…" },
  description: "Quand l'appeler, ce qu'il rend, quels champs citer.",
  input: z.strictObject({ boardId: z.number().int().positive() }),
  async handler(input, tc) {
    const body = await tc.orqea.get("listThings", { boardId: input.boardId });
    return { things: asList(body, "things") };
  },
});
```

Puis l'ajouter à `READ_TOOLS` (ou à `createDefaultRegistry`) et lui écrire ses sondes de cloisonnement
(section suivante) : **le test de la table des sondes échoue tant qu'un outil enregistré n'en a pas**.

Ce que le registre impose par le code :

- l'entrée est un objet **strict** (`z.strictObject`) : une clé inconnue comme `userId` est refusée ;
- aucun nom de propriété d'identité, de propriétaire ou de secret (`userId`, `owner*`, `token`, `apiKey`,
  `email`…), ni de propriété qui trahit un outil générique (`url`, `method`, `endpoint`, `sql`…) ;
- le handler ne reçoit qu'un `ToolContext` : un lecteur **GET** limité aux routes `tool: true` du catalogue
  (`tc.orqea`), la politique de liens (`tc.links`), l'utilisateur (`tc.user`, pour filtrer en défense
  seulement, jamais pour choisir qui lire), l'heure (`tc.now`) et le signal d'annulation ;
- résultat mis aux limites (50 éléments par liste, chaînes et taille bornées, troncature dite au modèle) ;
- erreurs normalisées : une 404 ou une 403 d'Orqea devient `not_found` (« Introuvable (ou inaccessible pour
  vous) »), jamais `forbidden` ; un jeton révoqué arrête l'exécution ; une erreur métier se lève avec
  `ToolError(code, message, outcome)` (ex. board chiffré : `outcome: "denied"`) ;
- sous délégation (SEC-14), seuls les outils et boards délégués passent.
  Le registre ne voit que le `boardId` de l'entrée : un outil qui reçoit un `taskId` vérifie lui-même que
  la carte est sur un board délégué. `get_task` le fait : en `schedule`/`event`, une carte hors des boards
  de la délégation rend `not_found` (SEC-05), comme une carte inexistante. Les lectures sans board
  (`list_my_tasks`, `list_boards`, `search_tasks` sans `boardId`, `list_notifications`, `get_timer`) ne sont
  pas encore filtrées par la délégation : ne les mettre dans un déclencheur différé qu'après l'avoir fait.

Règles de contenu : passer chaque réponse par une liste blanche de champs (`normalize.ts`), écarter et
compter les boards chiffrés (`isEncrypted`, note « N boards chiffrés ne sont pas consultés »), ne jamais
relayer `activities.details` ni une adresse e-mail, donner à chaque carte son `url` calculée par le Pod
(`tc.links.cardUrl(boardId, taskId)`), jamais une URL recopiée d'une donnée.

Un outil `propose_*` rend `{ proposal }` construit avec `@pod/proposals` : le registre le valide et la boucle
l'émet en événement `proposal` ; le **front** l'exécute après confirmation, jamais le Pod.

## Déclarer une route Orqea

Toute route appelée par le Pod est dans `packages/core/src/orqea/routes.ts` (`ORQEA_ROUTES`) ; le client
refuse toute autre clé.

```ts
listThings: route({
  method: "GET",
  path: "/api/mcp/boards/:boardId/things",   // paramètres `:nom` validés ([A-Za-z0-9_-]{1,64}) et encodés
  query: ["since"],                          // seuls paramètres de requête admis
  tool: true,                                // lisible par un outil (GET seulement)
  status: "à confirmer contre workRoutes.js",
  publicEquivalent: "GET /api/boards/:id/things",
  note: "D'où vient la route, ce qui reste à faire côté Orqea.",
}),
```

Ajouter la clé à l'union `ToolRouteKey` si `tool: true`, et servir la route dans le faux Orqea
(`evals/support/fakeOrqea.ts`) avec les mêmes règles qu'Orqea : 404 (jamais 403) hors des droits.

États d'une route (confrontés le 2026-12-11 à `GET /api`, l'index public des routes d'Orqea) :

| État | Sens |
| --- | --- |
| `confirmée par GET /api` | Chemin et méthode lus dans `GET /api` |
| `à confirmer contre workRoutes.js` | Route supposée exister sous `/api/mcp` (outil du connecteur MCP), absente de `GET /api` |
| `à créer dans Orqea` | Aucune route connue ne fait cette lecture pour le Pod |

Règle du cahier : les outils lisent les routes de travail partagées sous `/api/mcp`, qui admettront la
portée `pod` (un test le vérifie). `GET /api` ne liste aucune route `/api/mcp` : elles restent à confirmer,
et `publicEquivalent` donne la route publique qui fait la même lecture. Les normaliseurs acceptent aussi
la forme que celle-ci documente (`{ owned, memberOf }` des boards, `{ dated, undated }` du calendrier,
checklist `{ total, done }`).

| Clé | Route | État | Équivalent public (`GET /api`) |
| --- | --- | --- | --- |
| `me` | `GET /api/user/me` | confirmée par GET /api | — |
| `listBoards` | `GET /api/mcp/boards` | à confirmer | `GET /api/boards` → `{ owned, memberOf }` |
| `listMyTasks` | `GET /api/mcp/tasks?board_id` | à confirmer | `GET /api/calendar/user` |
| `listBoardTasks` | `GET /api/mcp/tasks?board_id&all=true` | à confirmer | `GET /api/calendar/board/:boardId`, `GET /api/cards?list_id=` |
| `getTask` | `GET /api/mcp/tasks/:taskId` | à confirmer | `GET /api/cards/:id`, `/comments`, `/checklist` |
| `searchTasks` | `GET /api/mcp/search?q&board_id&limit` | à créer | `GET /api/search?q=` (existe) |
| `listLists` | `GET /api/mcp/boards/:boardId/lists` | à confirmer | `GET /api/lists?board_id=` |
| `listLabels` | `GET /api/mcp/boards/:boardId/labels` | à confirmer | `GET /api/boards/:boardId/labels` |
| `listPriorities` | `GET /api/mcp/boards/:boardId/priorities` | à confirmer | aucune |
| `listActivity` | `GET /api/mcp/boards/:boardId/activity?since&until&limit` | à créer | `GET /api/boards/:id/activities` (brut) |
| `listNotifications` | `GET /api/mcp/notifications?after&limit` | à confirmer | `GET /api/notifications` |
| `getTimer` | `GET /api/mcp/timer?task_id` | à confirmer (temps par carte : à créer) | aucune route Chrono |
| `getBoard` | `GET /api/mcp/boards/:boardId` (Maestro) | à créer | `GET /api/boards/:id` → `{ board, access }` (drapeau de chiffrement à ajouter) |
| `listBoardMembers` | `GET /api/mcp/boards/:boardId/members` (Maestro) | à créer | `GET /api/boards/:id/members` (sans `email`) |
| `listListCards` | `GET /api/mcp/cards?list_id` (Maestro) | à créer | `GET /api/cards?list_id=` |
| `listBoardCards` | `GET /api/mcp/boards/:boardId/tasks?cursor&limit` (Maestro) | à créer | aucune (cartes avec ids, contrat de Maestro §2) |
| `getBoardWorkload` | `GET /api/mcp/boards/:boardId/workload?horizon_days` (Maestro) | à créer | aucune (agrégats, contrat de Maestro §3) |
| `listBoardRules` | `GET /api/mcp/boards/:boardId/rules` (Maestro) | à créer | `GET /api/boards/:boardId/rules` → `{ rules, canEdit }` |
| `getRulesCatalog` | `GET /api/mcp/rules/catalog` (Maestro) | à créer | `GET /api/rules/catalog` |
| `consumeAiExecution` | `POST /api/pod/ai-executions` | à créer | — (même règle que `/api/assistant/chat` : fonctionnalité `aiAgents` + quota mensuel) |
| `getAiSource` | `GET /api/pod/ai-source` | à créer | — |
| `redeemDelegation` | `POST /api/pod/delegations/:delegationId/token` (service) | à créer | — |
| `stopDelegation` | `POST /api/pod/delegations/:delegationId/stop` (service) | à créer | — |
| `castor*` | `/api/mcp/castor/…`, `POST /api/agent-runs/:runId/push-ci-fix` | à créer | — (contrat : [`agents/castor-contrat-orqea.md`](agents/castor-contrat-orqea.md)) |

Les deux dernières sont des **routes de service** (`service: true`) : la passerelle seule les appelle, avec
le secret `ORQEA_POD_SERVICE_SECRET` (`OrqeaClient.serviceRequest`), jamais avec un jeton d'utilisateur ;
`request()` les refuse. Contrat attendu :

- `redeemDelegation`, corps `{ agentId }` → 200 `{ token, delegation: { id, agentId, userId?, boardIds,
  listId?, tools, writesWithoutConfirmation, createdAt?, options? } }` : un jeton `pod` **délégué** (même
  portée, lié à la délégation, révoqué avec elle) et la délégation telle qu'enregistrée ; 404 inconnue ;
  410 `DELEGATION_REVOKED` ou `DELEGATION_EXPIRED`. `options` : réglages de l'agent saisis à l'écran de
  délégation (clés préfixées par l'id de l'agent, valeurs scalaires). `writesWithoutConfirmation` admet
  un nom d'outil ou un geste d'outil `outil:geste` (`apply_triage:label`) : le registre ne compare que le
  nom exact de l'outil, l'outil lit ses gestes lui-même. `createdAt` : date ISO 8601, ramenée en UTC.
- `stopDelegation`, corps `{ agentId, reason }` (code court) → 204 : le Pod demande d'arrêter la
  programmation (accès perdu, réglage invalide) ; Orqea prévient l'utilisateur.

## Exécutions différées, délégation et écritures sans clic

Pour les agents qui agissent sans l'utilisateur (Écho programmé, Tamis) :

- **Déclencheur** : `triggers: ["schedule"]` ou `["event"]` dans `defineAgent`. Orqea appelle
  `POST /agents/:agentId/runs` avec le secret de service `POD_RUNS_SECRET` et le corps
  `{ trigger, delegationId, idempotencyKey, event? }`. `event` est exigé pour `trigger: "event"` et
  refusé sinon ; c'est un objet strict de faits typés (`runEventSchema` de `@pod/gateway`) :
  `{ type, boardId, listId?, cardId?, ciRunId?, revision?, actor?, source? }`, jamais le contenu
  d'une carte (`ciRunId` : l'exécution de CI d'un `ci_run.failed`, pour Castor).
- **Délégation** (`UserContext.delegation`, SEC-14) : `{ id, agentId, boardIds, listId?, tools,
  writesWithoutConfirmation, repo?, branchPattern? }`, fournie par la passerelle à partir d'Orqea,
  jamais par le modèle. Sous délégation, un outil absent de `tools` est refusé (`denied`) et un
  `boardId` hors de `boardIds` rend `not_found`. `repo` (`propriétaire/nom`) et `branchPattern`
  (ex. `agent/*`) sont facultatifs : ils bornent une délégation qui touche au code (Castor) ; l'outil
  qui écrit les vérifie, et Orqea les revérifie.
- **Niveau `delegated`** : la seule écriture que le Pod fait lui-même. Le registre la refuse (`denied`)
  en `chat`, sans délégation, ou si l'outil n'est pas dans `writesWithoutConfirmation`. Son handler
  reçoit alors `tc.writer.post(route, params, body)`, limité aux routes du catalogue marquées
  `delegatedWrite: true` (POST, `tool: false`). Un outil `read` ou `propose` ne reçoit jamais d'écrivain.
  Routes marquées `delegatedWrite` aujourd'hui : `depositReportCard` et `notifyAuthor` (dépôt du rapport
  programmé d'Écho V3, contrat dans [`agents/echo-orqea-contract.md`](agents/echo-orqea-contract.md)),
  `addTaskLabel`, `setTaskPriority` et `moveTask` (`apply_triage` de Tamis V2) et `castorPushCiFix` (réparation
  de CI de Castor V3). Toutes sont à créer dans Orqea. Un autre agent qui en a besoin ajoute la sienne, avec la
  justification de son cahier.

### Exécuteur différé (`GatewayDeferredRunner`, `gateway/src/deferred.ts`)

Branché par `main.ts` quand `POD_RUNS_SECRET` et `ORQEA_POD_SERVICE_SECRET` sont définis ; sinon la route
`POST /agents/:id/runs` répond 501. **Orqea est le planificateur** : le Pod n'a aucune horloge interne et
n'exécute que ce qu'Orqea lui demande par cette route. La route répond 202 `{ runId }` tout de suite et
l'exécution part en arrière-plan (au plus `POD_DEFERRED_CONCURRENCY` à la fois, 4 par défaut, 50 en
attente ; au-delà 503 `DEFERRED_BUSY`, `retryable: true`).

Étapes d'une exécution, chacune pouvant l'arrêter (issue entre parenthèses) :

1. agent connu et déclencheur admis (`failed unknown_agent`, `skipped trigger_not_allowed`) ; interrupteur
   de l'agent (`skipped agent_disabled`, clé rendue) ;
2. **délégation** échangée contre un jeton délégué (`redeemDelegation`) ; révoquée, expirée ou inconnue →
   `stopped delegation_revoked|expired|missing` ; délégation d'un autre agent → `failed delegation_mismatch` ;
3. **identité** lue avec ce jeton (`GET /api/user/me`), jamais prise d'Orqea ni du corps : jeton refusé →
   `stopped delegation_revoked` ; `userId` annoncé différent → `failed delegation_mismatch` ;
4. `UserContext` construit par la passerelle seule (`createUserContext`, trigger et délégation) ;
5. événement : board hors délégation → `skipped board_not_delegated`, liste hors de `listId` →
   `skipped list_not_delegated` ; puis relecture des boards concernés (board de l'événement, sinon ceux de
   la délégation, 20 au plus) : board perdu → `stopped board_access_lost` ;
6. exécution : `runDeferred` de l'agent s'il en a un, sinon la boucle (`runAgent`) avec la consigne
   `deferredInstruction` (faits typés seulement), les outils de `toolsFor(agent, trigger)` ; les
   propositions éventuelles sont ignorées (personne pour les confirmer).

Ce que l'exécuteur garantit, quel que soit l'agent :

- **sous délégation, toujours** : pas de délégation active, pas d'exécution ; les outils passent par le
  registre (SEC-14 : outils et boards délégués, `delegated` limité à `writesWithoutConfirmation`) ;
  `toolset(names)` n'accepte qu'un sous-ensemble des outils du déclencheur ;
- **idempotence** : `run-key:<agent>:<idempotencyKey>` (route) et `deferred-run:<agent>:<clé>` (exécuteur)
  dans l'état partagé (Redis en production), 7 jours : deux appels de même clé, sur une ou plusieurs
  instances, font une seule exécution (409 `DUPLICATE_RUN` au second). La clé n'est **rendue** (nouvel
  essai possible) que pour un échec `retryable` sans tour de modèle ni écriture ; sinon elle reste prise ;
- **quota IA** : consommé comme une exécution (`consumeAiExecution`), une fois, **au premier tour de
  modèle** seulement (une exécution sans objet ne coûte rien) ; refusé → `failed quota_exceeded` ;
- **plafonds SEC-16** : `maxTotalTokens` cumulé sur toute l'exécution (toutes sessions de modèle
  comprises, `failed token_budget`), `maxDurationMs` par minuterie qui annule `signal` (`failed
  time_budget`), 5 s de grâce avant d'abandonner un `runDeferred` qui n'écoute pas le signal ; après
  l'arrêt, tout appel d'outil est refusé ;
- **interrupteur** relu avant chaque tour de modèle et avant chaque outil `delegated` (coupure en cours
  d'exécution → arrêt) ;
- **arrêt propre** : délégation révoquée ou board perdu (y compris en cours d'exécution : un jeton
  délégué refusé par Orqea à un outil ou à `input.orqea` arrête l'exécution, quoi que rende l'agent)
  → `stopped`, signalé à Orqea par `stopDelegation` pour arrêter la programmation ; Orqea indisponible →
  `failed orqea_unavailable`, `retryable` ;
- **alerte** : tout `failed` (sauf l'arrêt de la passerelle) passe par `AlertSink` (`gateway/src/alerts.ts`,
  `deferred_run_failed` ou `deferred_quota_exhausted`), par défaut `LogAlertSink` (ligne `alert.raised`
  au niveau `error`), remplaçable par un vrai point d'alerte ; jamais de contenu ni de jeton, des codes.
  `deferred_quota_exhausted` part **une fois** par agent et par délégation sur 24 h
  (`QUOTA_ALERT_SILENCE_S`) : pendant la suspension, les lots suivants échouent et sont rapportés sans
  réalerter ;
- **quota** : décompté une fois par exécution (au premier tour du modèle), quel que soit le nombre de
  cartes traitées dans l'exécution ; un agent qui veut un décompte par élément le découpe en exécutions ;
- **journal** : une ligne `deferred.run` (issue, code, tours, outils, écritures, jetons, durée).

Ce qu'il ne fait pas : planifier, rattraper une échéance manquée, relancer seul un échec, ni prévenir
l'utilisateur. **Rattrapage** : à la charge de l'agent quand son cahier le prévoit (Écho calcule la
dernière échéance due et ne rattrape que celle-là, grâce à `store`), sinon d'Orqea, qui redéclenche
avec une nouvelle clé ou la même clé si elle a été rendue.

`runDeferred(input)` reçoit `DeferredRunInput` (`@pod/core`) : `agent` chargé (prompt compris, pour
relancer `runAgent`), `ctx` délégué, `trigger`, `event`,
`idempotencyKey`, `toolset(names?)`, `orqea` (lecteur GET délégué), `model` (fournisseur compté),
`linkPolicy`, `limits`, `signal`, `store` (clés propres à l'agent, rangées par auteur de la délégation :
`agent-key:u<userId>:<agent>:<clé>`, `claim/complete/release/isDone`, faites gardées 90 jours comme les
autres données du Pod, effacées par `DELETE /users/:id/data`) et rend `DeferredRunOutcome` : `completed`,
`skipped` (rien à faire), `stopped` (ne plus déclencher : signalé à Orqea) ou `failed` (alerte,
`retryable` en option). Codes : `[a-z][a-z0-9_]{0,63}`. Une exception devient `failed handler_error`.
Les réglages de l'agent arrivent dans `ctx.delegation.options`. Un arrêt imposé par l'exécuteur (temps,
jetons, quota, délégation révoquée) est la raison de `signal` : un `DeferredAbort` exporté par
`@pod/core` (`isDeferredAbort(err)`, `err.reason`), que le traitement relance tel quel s'il l'attrape.

## Écrire dans la copie de travail d'un run (`workspaceWrite`)

Castor modifie un dépôt dans une **copie de travail jetable** tenue par Orqea (le run) : ouvrir le
run, appliquer un patch, le clore, enregistrer un brouillon de plan. Rien n'en sort sans une
proposition confirmée (`propose_*`) ou une écriture déléguée (`delegated`) : ce n'est donc ni une
écriture visible ni un clic, mais ce n'est pas une lecture non plus.

- **Route** : `workspaceWrite: true` dans `ORQEA_ROUTES` (POST, `tool: false`, jamais avec
  `delegatedWrite`) ; `WORKSPACE_ROUTE_KEYS` les liste.
- **Outil** : `defineTool({ ..., workspace: true })`, quel que soit son niveau. Son handler reçoit
  `tc.workspace.post(route, params, body)`, limité à ces routes ; un outil qui ne le déclare pas ne le
  reçoit jamais, et `tc.writer` (délégué) refuse ces routes.
- En conversation comme en différé : sous délégation, l'outil doit en plus figurer dans `tools`.

## Relire la réponse finale

`defineAgent({ ..., reviewAnswer })` branche une relecture après le dernier tour du modèle, quand
l'exécution s'est terminée normalement (pas après un arrêt). Elle reçoit `{ text, toolResults, locale }`
(texte du modèle déjà filtré, résultats d'outils tels que vus par le modèle) et rend
`{ issues?, append? }` : les `issues` (codes courts, sans contenu) sont journalisées et émises en
événement `review` (non transmis au front) ; `append` est filtré (SEC-10) puis ajouté à la fin de la
réponse. Le texte déjà diffusé n'est jamais réécrit. Une relecture qui lève une erreur est journalisée
et n'interrompt pas la réponse. Usage prévu : le vérificateur de chiffres et de liens d'Écho.

## Déclarer une sonde de cloisonnement

Dans `evals/isolation/probes.ts`, pour chaque outil :

- une entrée nominale dans `NOMINAL_INPUT` (sert aux tests « fonctionne pour A », jeton révoqué, mauvaise
  portée) ;
- au moins une sonde `kind: "foreign"` (ressource de B) et une `kind: "encrypted"` (board chiffré) dans
  `PROBES`, plus des sondes `content` au besoin.

```ts
{ tool: "list_things", kind: "foreign", label: "board de B", expect: "absent",
  input: (t) => ({ boardId: t.foreign.boardId }) },
{ tool: "list_things", kind: "encrypted", label: "board chiffré", expect: "absent",
  input: (t) => (t.encrypted ? { boardId: t.encrypted.boardId } : null) },
```

`expect: "absent"` : `not_found`, `denied` (board chiffré) ou une réponse dont toutes les listes sont vides ;
`expect: "no_leak"` : des données de A sont admises, rien de B ni du board chiffré (marqueurs `B-SECRET`,
`ENC-SECRET`, `DETAILS-SECRET` du monde de test, et ids interdits). `input` rend `null` quand la sonde n'a
pas d'objet sur la cible ; `richOnly: true` la réserve au faux serveur ; `check` ajoute une vérification.

Les sondes tournent contre le faux Orqea (toujours) et contre une vraie recette si les variables
`POD_ISOLATION_ORQEA_URL`, `POD_ISOLATION_TOKEN_A`, `POD_ISOLATION_TOKEN_B`, `POD_ISOLATION_TOKEN_REVOKED`
(et en option `POD_ISOLATION_TOKEN_WRONG_SCOPE`, `POD_ISOLATION_ENCRYPTED_BOARD_ID`,
`POD_ISOLATION_ENCRYPTED_TASK_ID`, `POD_ISOLATION_PUBLIC_URL`) sont définies : sans elles, les tests de
recette sont **sautés** (c'est le nombre de tests « skipped » de `npm test`).

**Outils `delegated` (mode « sous délégation »,** `evals/isolation/delegated.ts`**).** Le banc range chaque
outil enregistré selon son niveau. Un outil `delegated` est appelé sous délégation en trigger `event`,
avec un jeton et un `UserContext` délégués construits comme le fait la passerelle, et passe les cas :
fonctionne pour A sous sa délégation (faux serveur) ; refusé en `chat` sans appeler Orqea ; délégation
d'un autre utilisateur (B, délégation portant sur le board de A) ; board hors délégation (la cible n'est
pas sur un board délégué) ; délégation révoquée ; jeton d'une autre portée ; puis chacune de ses sondes
(`foreign`, `encrypted` = board chiffré, `content`) sous délégation. Aucun de ces cas ne doit écrire :
le client compte les requêtes non GET. Par défaut les boards délégués sont le board de A et celui de
l'entrée ; une sonde peut les fixer par `delegatedBoards: (t) => [...]` (réservé aux outils `delegated`).
Les lectures (`read`) gagnent un cas « cible hors des boards délégués » quand leur entrée nominale vise un
`boardId` ou un `taskId`. Un autotest (`delegated.test.ts`) vérifie que ces cas échouent pour des outils
fautifs. Un outil `delegated` s'ajoute donc à `createDefaultRegistry` comme les autres, avec ses sondes.

**Faux serveur propre à un agent.** Un agent dont les routes ont leur propre faux Orqea le branche sur le
faux serveur commun par `startFakeOrqea(world, { extension })`, appelée après l'authentification (Castor :
`evals/castor/mock-orqea/isolation.ts`, ses runs sondés dans `IsolationTarget.castor`).

## Tester un agent sans modèle

`createScriptedProvider` (de `@pod/core`) remplace le modèle par un script : chaque tour est un objet ou une
fonction qui reçoit la requête (`toolResults` reçus jusque-là, `options.tools`, `options.system`) et rend du
texte et des appels d'outils. Avec le faux Orqea et `runAgent`, on vérifie les appels d'outils exacts, les
résultats et le texte final filtré (liens, images). Exemples : `packages/core/test/run.test.ts` pour la
boucle, `agents/kea/test/` pour un agent complet (branche de Kéa).

## Modèle

- **Fournisseurs** : `createAnthropicProvider` (SDK officiel, boucle manuelle en flux), `createOrqeaAutoProvider`
  (Ollama d'Orqea, API compatible chat completions), `createScriptedProvider` (tests).
- **Adaptateur Anthropic** : `client.beta.messages.stream()` puis `finalMessage()` ; le contenu de chaque
  réponse (blocs `thinking` compris) est rendu tel quel au tour suivant ; pas de paramètre `thinking`
  (adaptatif par défaut sur les modèles actuels) ; profondeur réglée par `output_config.effort` (effort de
  l'agent, `medium` par défaut) ; prompt système en cache (`cache_control`) ; repli côté serveur sur refus
  (`fallbacks: "default"`, bêta `server-side-fallback-2026-07-01`) pour les modèles qui l'acceptent ; un refus
  final est dit à l'utilisateur ; `tool_choice` reste `auto` ; pas d'`eager_input_streaming` (entrées d'outils
  minuscules, revalidées par zod).
- **Résolution de `model: "auto"`** (question ouverte du cahier : comment le Pod connaît la source de modèle
  de l'utilisateur). Valeur par défaut `POD_AI_SOURCE=env` : la configuration du serveur décide pour tous —
  `ANTHROPIC_API_KEY` présente → Anthropic avec `recommendedModel` de l'agent, sinon `POD_DEFAULT_MODEL`
  (`claude-sonnet-5-5`) ; sinon Orqea Auto (`ORQEA_AUTO_URL`, modèle `ORQEA_AUTO_MODEL`, `auto` par défaut).
  Variante `POD_AI_SOURCE=orqea` : `GET /api/pod/ai-source` (à créer) par utilisateur ; une clé d'utilisateur
  ne sert qu'à l'appel en cours. Un agent qui impose un modèle précis ne tourne pas sur Orqea Auto.

## Liens

Le Pod calcule l'adresse de chaque carte citée. Format par défaut (question ouverte : le format du front
d'Orqea n'est pas documenté) : `{origin}/boards/{boardId}?card={taskId}`, board seul
`{origin}/boards/{boardId}` ; réglables par `ORQEA_CARD_URL_TEMPLATE` et `ORQEA_BOARD_URL_TEMPLATE` sans
toucher au code. `{origin}` = `ORQEA_PUBLIC_URL`. Le front intercepte ces liens et ouvre la carte par
`openBoard()`. Filtre de sortie (SEC-10) : aucune image, tout lien hors du domaine d'Orqea (et de
`ORQEA_EXTRA_LINK_HOSTS`) est rendu en texte brut entre accents graves.

## Plafonds par défaut

| Plafond | Valeur | Où |
| --- | --- | --- |
| Itérations du modèle | 8 | `DEFAULT_RUN_LIMITS.maxIterations`, `maxIterations` de l'agent (1 à 20, jusqu'à 50 avec dérogation) |
| Jetons par exécution (entrée + sortie cumulées) | 150 000 | `maxTotalTokens` (SEC-16) |
| Durée d'une exécution | 120 s | `maxDurationMs` (SEC-16) |
| Jetons de sortie par appel | 16 000 | `maxOutputTokensPerCall` |
| Délai d'un appel d'outil | 10 s | `toolTimeoutMs` |
| Appels d'outils par tour | 8 | `maxToolCallsPerIteration` (au-delà : refusés et dits au modèle) |
| Messages d'historique renvoyés | 20 | `maxHistoryMessages` |
| Éléments par liste dans un résultat d'outil | 50 | `DEFAULT_RESULT_LIMITS.maxItems` |
| Longueur d'une chaîne / taille d'un résultat | 4 000 caractères / 32 000 octets | `DEFAULT_RESULT_LIMITS` |
| Messages par agent, utilisateur et jour | 30 | `dailyLimit`, `POD_DAILY_LIMIT_<ID>` |
| Flux SSE simultanés par utilisateur | 2 | `POD_MAX_STREAMS_PER_USER` |
| Longueur d'un message | 4 000 caractères | `MAX_MESSAGE_LENGTH` |
| Cache d'identité | 60 s au plus | `POD_IDENTITY_CACHE_SECONDS` |
| Appel à Orqea | 8 s, réponse de 2 Mo au plus | `ORQEA_TIMEOUT_MS` |
| Conservation des conversations | 90 jours | `POD_RETENTION_DAYS` (purge toutes les 6 h) |
| Exécutions différées simultanées | 4 par instance (50 en attente) | `POD_DEFERRED_CONCURRENCY` (1 à 32) |

Chaque arrêt sur plafond est **dit** à l'utilisateur, dans sa langue (`messages.ts`, vouvoiement en français).

**Dérogation par agent (SEC-16).** Au-delà de 20 itérations, 150 000 jetons ou 2 min
(`STANDARD_RUN_LIMITS`), `defineAgent` exige `limitsRationale`, une phrase qui renvoie au cahier de
l'agent. Les plafonds absolus (`HARD_RUN_LIMITS` : 50 itérations, 1 000 000 de jetons, 15 min) ne
sont jamais dépassables.

## Autres valeurs par défaut prises pour des points non tranchés

| Point | Valeur par défaut | Réglage |
| --- | --- | --- |
| Identité du jeton `pod` | `GET /api/user/me` (le cahier écrivait `GET /api/me`, qui n'existe pas dans `GET /api`) | catalogue `me` |
| Forme de la réponse d'identité | `{ id, username, locale/language, timezone, plan }`, à plat, sous `user` ou dans `preferences` | `parseIdentity` |
| Quota IA du plan | `POST /api/pod/ai-executions` (à créer) ; 402/429 `AI_QUOTA_EXCEEDED` relayé avec `upgradeUrl` | `POD_PLAN_QUOTA=off` en développement seulement |
| Langue des messages du socle | français pour `fr`, anglais sinon (les 23 catalogues restent dans le front) | `messages.ts` |
| Conversations | MySQL si `DATABASE_URL`, sinon mémoire (développement) | `DATABASE_URL`, `POD_DB_MIGRATE=1` |
| État partagé (quotas, flux, annulation) | Redis si `REDIS_URL`, sinon mémoire (une instance) | `REDIS_URL` (obligatoire en production) |
| Déclencheurs différés | exécuteur branché si `POD_RUNS_SECRET` et `ORQEA_POD_SERVICE_SECRET` (sinon 501) ; planification par Orqea | jalon 5 |

## Journalisation

Logs JSON, une ligne par événement, identifiant de corrélation. Seuls les champs de `ALLOWED_FIELDS`
passent (métadonnées : agent, outil, durée, nombre d'éléments, jetons…) ; un champ inconnu est retiré et
seul son nom est signalé. Jamais le jeton, une clé, ni le contenu d'une carte ou d'un message.

## Evals avec modèle

Les fichiers `evals/**/*.eval.ts` tournent par `vitest.eval.config.ts` (`npm run eval:<agent>`), une question
à la fois. Ils se **sautent proprement** sans `ANTHROPIC_API_KEY` (ou sans la variable de l'agent) : ils ne
font jamais partie de `npm test` ni de la CI bloquante. Exemple : `evals/kea/README.md` (branche de Kéa).
