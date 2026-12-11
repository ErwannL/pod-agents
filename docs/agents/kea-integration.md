# Kéa : ce qu'il reste à faire côté Orqea

Ce document liste le travail **hors de ce dépôt** pour ouvrir Kéa V1 aux utilisateurs : dans le backend
d'Orqea (dépôt `epitrello`, dossier `backend/`), dans son front et dans son déploiement. Le côté Pod
(agent, outils, passerelle, tests, evals) est dans ce dépôt ; voir [`kea.md`](kea.md) pour le cahier et
[`../socle.md`](../socle.md) pour le socle.

Les chemins de fichiers d'Orqea viennent du cahier commun et des contrats déjà rédigés pour d'autres
clients d'Orqea (Marée, extension, Poche). Le code de `backend/src/assistant/` et de
`backend/test/assistant/` n'était pas lisible depuis ce dépôt : la section « Portage » dit ce qu'il faudra
vérifier quand il le sera.

## Vue d'ensemble

```text
Front Orqea ──(1) POST /api/pod/token (session)────────────▶ Backend Orqea   [à créer]
            ◀─(2) jeton `pod`, 15 min ──────────────────────
Front Orqea ──(3) POST /pod/agents/kea/chat + jeton (SSE)─▶ nginx ─▶ Passerelle Pod   [fait]
                                                               │
             Passerelle ──(4) GET /api/user/me + jeton ───────▶ Backend Orqea   [portée pod à admettre]
             Passerelle ──(5) POST /api/pod/ai-executions ────▶ Backend Orqea   [à créer]
             Passerelle ──(6) GET /api/mcp/... + jeton ───────▶ Backend Orqea   [portée pod à admettre]
Backend Orqea ──(7) DELETE /users/:id/data (secret) ────────▶ Passerelle Pod   [à brancher]
```

| # | Chantier | Où | Bloquant pour la V1 |
| --- | --- | --- | --- |
| 1 | Portée `pod` et `POST /api/pod/token` | `auth/tokenScopes.js`, `middleware/patAuth.js`, nouvelle route | oui |
| 2 | `pod` admis sur `GET /api/user/me` et sur les routes de travail | `routes/api/work/workRoutes.js` (`/api/mcp`) | oui |
| 3 | Routes « à créer » : recherche, activité, temps par carte, quota | `workRoutes.js`, nouvelle route `/api/pod/*` | oui (sauf `ai-source`) |
| 4 | Déploiement du conteneur et nginx SSE | `deploy/oracle/*.sh`, configuration nginx | oui |
| 5 | Effacement et export RGPD | `privacy/accountErasure.js`, `personalDataExport.js`, `Docs/RGPD.md` | oui |
| 6 | Panneau « Demander à Kéa » | front | oui |
| 7 | Redirection de `/api/assistant/chat` | `backend/src/assistant/` | critère d'acceptation, après les tests |
| 8 | Portage et non-régression de l'assistant actuel | `backend/src/assistant/`, `backend/test/assistant/` | critère d'acceptation |

## 1. Jeton `pod`

**Portée.** Ajouter `pod` à `TOKEN_SCOPES` dans `backend/src/auth/tokenScopes.js`, avec son commentaire
d'en-tête, **et** à `settings.api_tokens.scope.*` côté interface (règle écrite en tête du fichier : une
portée nouvelle s'ajoute aux deux endroits). Comme `poche`, `extension` et `maree`, la portée est refusée
partout ailleurs par `createPatAuth` (403 `TOKEN_SCOPE`). Une constante dédiée, sur le modèle de
`MAREE_SCOPES` :

```js
// Le Pod (agents IA, pod-agents) : lecture des routes de travail `/api/mcp` et de
// `GET /api/user/me`, décompte du quota IA. Jamais une écriture en V1.
export const POD_SCOPES = Object.freeze(['pod']);
```

**Frappe.** `POST /api/pod/token`, **session requise** (jamais un PAT : un jeton ne frappe pas un autre
jeton), réponse `{ token, expiresAt }` :

- durée **15 minutes**, sans renouvellement : le front en redemande un à l'expiration ;
- révocation par `token_version`, comme une session (déconnexion de tous les appareils, changement de
  mot de passe, effacement) ; un jeton révoqué répond 401 `{ code: 'TOKEN_REVOKED' }`, un compte effacé
  410 `ACCOUNT_ERASED` (le Pod traite les deux comme « non autorisé » et oublie le jeton) ;
- le jeton ne figure jamais dans une URL ni dans un log ; il n'est pas stocké en clair (empreinte
  SHA-256 comme les PAT, ou JWT court signé portant `tv` : au choix d'Orqea, le Pod ne lit pas le jeton) ;
- limiteur de débit propre (le front en demande au plus un toutes les 15 minutes par onglet).

**Codes attendus par le Pod** (`packages/core/src/orqea/client.ts`, `mapError`) :

| Réponse d'Orqea | Lecture par le Pod |
| --- | --- |
| 401 `TOKEN_REVOKED` | jeton révoqué : flux arrêté, jeton oublié, le front en redemande un |
| 401 autre, 410 | non autorisé |
| 403 `TOKEN_SCOPE` | portée refusée (erreur de configuration, journalisée) |
| **403 autre, 404** | **introuvable** : un refus d'accès à une ressource doit être indiscernable d'une ressource absente (SEC-05) |
| 402, ou 429 `*QUOTA*` / `*PLAN_LIMIT*` avec `upgradeUrl` | quota du plan atteint, relayé à l'utilisateur |
| 429 autre | trop de requêtes |

## 2. Routes lues par Kéa

Règle du cahier commun : **les routes de travail partagées (`routes/api/work/workRoutes.js`), déjà
montées sous `/api/mcp` et `/api/ext`, admettent la portée `pod`**, sans nouvelle route métier sans
besoin prouvé. Le Pod ne lit que ce qui est déclaré dans son catalogue
(`packages/core/src/orqea/routes.ts`) ; chaque entrée y porte son état :

- **confirmée par GET /api** : la route figure dans la documentation de l'API d'Orqea ;
- **à confirmer contre workRoutes.js** : la documentation publique de `GET /api` ne liste aucune route
  `/api/mcp` ; le chemin vient du serveur MCP d'Orqea et doit être vérifié dans `workRoutes.js` ;
- **à créer dans Orqea** : aucune route existante ne rend ce qu'il faut.

| Clé du catalogue | Route | État | À faire côté Orqea |
| --- | --- | --- | --- |
| `me` | `GET /api/user/me` | confirmée | admettre `pod` (à côté de la session) ; rendre `id`, `username`, langue (`language` ou `preferences.language`), fuseau (`timeZone` ou `preferences.timeZone`) et plan (`plan`) |
| `listBoards` | `GET /api/mcp/boards` | à confirmer | admettre `pod` ; boards owner ou membre, drapeau `encryption_enabled`, **aucun titre en clair** pour un board chiffré, nombre de boards chiffrés exclus si possible (`excludedEncrypted`) |
| `listMyTasks` | `GET /api/mcp/tasks?board_id=` | à confirmer | admettre `pod` ; cartes **assignées** au porteur du jeton |
| `listBoardTasks` | `GET /api/mcp/tasks?board_id=&all=true` | à confirmer | admettre `pod` ; toutes les cartes d'**un** board que l'utilisateur voit (404 sinon) ; vérifier que `all=true` existe bien dans `list_my_tasks` du MCP, sinon l'ajouter, **toujours** avec `board_id` |
| `getTask` | `GET /api/mcp/tasks/:taskId` | à confirmer | admettre `pod` ; 404 (jamais 403) hors des droits ; description, checklist, commentaires |
| `listLists` | `GET /api/mcp/boards/:boardId/lists` | à confirmer | admettre `pod` |
| `listLabels` | `GET /api/mcp/boards/:boardId/labels` | à confirmer | admettre `pod` |
| `listPriorities` | `GET /api/mcp/boards/:boardId/priorities` | à confirmer | admettre `pod` ; `GET /api` ne liste aucune route de priorités : à vérifier dans le MCP (`list_priorities`), à créer sinon |
| `listNotifications` | `GET /api/mcp/notifications?after=&limit=` | à confirmer | admettre `pod` ; notifications du porteur seulement, drapeau `board_encrypted` |
| `getTimer` | `GET /api/mcp/timer` | à confirmer | admettre `pod` ; minuteur en cours **du porteur** |
| `getTimer` (temps par carte) | `GET /api/mcp/timer?task_id=` | **à créer** | temps passé **par le porteur seul** sur la carte (Chrono ne montre à chacun que son temps) ; le Pod filtre de toute façon les entrées d'autres utilisateurs |
| `searchTasks` | `GET /api/mcp/search?q=&board_id=&limit=` | **à créer** | monter le service de `GET /api/search` (recherche globale : board à titre chiffré exclu et compté) dans `workRoutes.js`, filtré par les boards accessibles **au moment** de la requête |
| `listActivity` | `GET /api/mcp/boards/:boardId/activity?since=&until=&limit=` | **à créer** | faits typés seulement (type, date, carte, listes de départ et d'arrivée, auteur), **jamais `activities.details`** ; les routes publiques (`/api/boards/:id/activities`) n'ont ni `since` ni `until` |
| `consumeAiExecution` | `POST /api/pod/ai-executions` | **à créer** | voir § 3 |
| `getAiSource` | `GET /api/pod/ai-source` | à créer, **facultative** | voir § 3 ; non appelée par défaut (`POD_AI_SOURCE=env`) |

**Formes de réponse.** Les normaliseurs du Pod (`packages/tools/src/normalize.ts`) acceptent plusieurs
formes (`{ boards }`, tableau nu, `{ owned, memberOf }` de `GET /api/boards`, `{ dated, undated }` du
calendrier, checklist en tableau ou en résumé `{ total, done }`). La forme de référence, celle contre
laquelle tous les tests du Pod tournent, est celle du faux Orqea (`evals/support/fakeOrqea.ts`) : la
reprendre telle quelle évite tout aller-retour. En résumé :

```text
GET /api/mcp/boards                → { boards: [{ id, title, role, archived, encryption_enabled }] }
GET /api/mcp/tasks                 → { tasks: [{ id, number, title, board_id, board_title, list_id, list_title,
                                       due_date, start_date, completed, archived, priority: { id, title } | null,
                                       labels: [{ id, title }], assignees: [{ id, username }], board_encrypted }] }
GET /api/mcp/tasks/:id             → { task: { …comme ci-dessus, board: { id, title, encryption_enabled },
                                       description, checklist: [{ title, done }], comments: [{ author, created_at, text }] } }
GET /api/mcp/boards/:id/<x>        → { board: { id, title, encryption_enabled }, lists | labels | priorities | activities: [...] }
GET /api/mcp/notifications         → { notifications: [{ id, type, created_at, read, card_id, board_id, message, board_encrypted }] }
GET /api/mcp/timer[?task_id=]      → { running: { card_id, card_title, board_id, started_at, board_encrypted } | null,
                                       board?, entries?: [{ user_id, card_id, seconds }] }
```

**Boards chiffrés.** Jamais servis en clair : une carte, une notification ou un minuteur d'un board
chiffré porte `board_encrypted: true` (ou `encryption_enabled` sur le board) ; le Pod refuse alors la
ressource comme introuvable et dit seulement combien de boards chiffrés ne sont pas consultés.

**Recette des routes à confirmer.** Une fois `pod` admis en recette, lancer les sondes de cloisonnement
contre la vraie API (elles sautent aujourd'hui faute de cible) :

```bash
POD_ISOLATION_ORQEA_URL=https://<recette> POD_ISOLATION_TOKEN_A=… POD_ISOLATION_TOKEN_B=… \
  POD_ISOLATION_FOREIGN_BOARD_ID=… POD_ISOLATION_FOREIGN_TASK_ID=… POD_ISOLATION_ENCRYPTED_BOARD_ID=… \
  npm run test:isolation
```

(variables exactes : `evals/isolation/targets.ts`). Chaque route qui passe sa sonde change d'état dans
le catalogue : « confirmée par la recette », avec la forme réelle.

## 3. Quota IA du plan et source du modèle

**`POST /api/pod/ai-executions`** (portée `pod`) : décompte une exécution sur le quota IA du plan
(`billing/plans.js`) avec **exactement** la règle de `POST /api/assistant/chat` aujourd'hui (fonctionnalité
`aiAgents` + quota mensuel d'exécutions, `requireAiExecution`), pour que basculer de l'assistant à Kéa
ne change rien au décompte.

- Corps : `{ agent: 'kea', trigger: 'chat' }` (à journaliser, pas à facturer différemment en V1).
- Réponses : 200 ou 204 si accordé ; 402 (ou 429) `{ code: 'AI_QUOTA_EXCEEDED', upgradeUrl }` si refusé.
  Le Pod relaie le refus au front (HTTP 402, `code`, `message` traduit, `upgradeUrl`) **avant** d'appeler
  le modèle ; il n'a rien coûté.
- Idempotence : le Pod appelle la route une fois par message, après avoir résolu le modèle.
- Une exécution n'est pas rendue si le modèle échoue ensuite (comportement actuel de l'assistant à
  vérifier : s'il rend le crédit, ajouter `DELETE /api/pod/ai-executions/:id`).

**Source du modèle.** Le cahier dit « `auto`, résolu comme dans Orqea (clé de l'utilisateur, sinon Orqea
Auto) ». Par défaut le Pod décide par sa configuration (`POD_AI_SOURCE=env` : clé Anthropic du serveur,
sinon Orqea Auto) ; aucune clé d'utilisateur ne quitte Orqea. Pour reprendre `resolveAiSource` à
l'identique, créer `GET /api/pod/ai-source` (portée `pod`) → `{ source: 'user_key' | 'orqea_key' |
'orqea_auto', provider?, apiKey? }` et passer le Pod en `POD_AI_SOURCE=orqea`. **Décision à prendre**
côté Orqea : faire sortir ou non la clé d'un utilisateur vers le Pod (elle ne serait jamais stockée ni
journalisée par le Pod, mais elle traverserait le réseau interne).

## 4. Déploiement

Un conteneur sur les VM d'Orqea (recette puis prod), sur le réseau Docker interne, derrière le même nginx
que l'API, selon le modèle des applications tierces (`deploy/oracle/*.sh`). Variables de la passerelle
(`gateway/src/config.ts`) :

| Variable | Valeur |
| --- | --- |
| `ORQEA_API_URL` | URL interne de l'API (réseau Docker) |
| `ORQEA_PUBLIC_URL` | URL publique d'Orqea (liens vers les cartes) |
| `ANTHROPIC_API_KEY` et/ou `ORQEA_AUTO_URL`, `ORQEA_AUTO_MODEL` | source du modèle (au moins une) |
| `REDIS_URL` | obligatoire dès deux instances (quotas, flux, annulation) |
| `DATABASE_URL` | base MySQL **propre au Pod** (conversations) ; `POD_DB_MIGRATE=1` au premier démarrage |
| `POD_ERASURE_SECRET` | secret partagé avec Orqea pour l'effacement et l'export (≥ 32 caractères) |
| `ORQEA_UPGRADE_URL` | lien « voir les offres » si Orqea n'en donne pas |
| `POD_DAILY_LIMIT_KEA` | facultatif : plafond par jour (30 par défaut) |

**nginx.** La route SSE doit être servie sans tampon et avec un délai de lecture plus long que le
plafond d'une exécution (120 s) ; la passerelle envoie un commentaire `ping` toutes les 15 s et l'en-tête
`X-Accel-Buffering: no`, mais la configuration doit le garantir :

```nginx
location /pod/ {
    proxy_pass http://pod-gateway:8080/;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header X-Request-Id $request_id;   # repris comme identifiant de corrélation
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 180s;
    client_max_body_size 64k;
}
```

Les routes de service (`/users/:id/data`, `/agents/:id/runs`, `/admin/agents`) ne doivent **pas** être
exposées publiquement : `location /pod/users/ { return 404; }` (et de même pour `runs` et `admin`), Orqea
les appelant par le réseau interne.

## 5. Données personnelles

Les conversations sont dans la base du Pod, conservées 90 jours (purge automatique de la passerelle),
supprimables une à une par l'utilisateur.

- **Effacement du compte** : `privacy/accountErasure.js`, le chemin d'effacement unique, appelle
  `DELETE {POD_URL}/users/:id/data` avec `Authorization: Bearer <POD_ERASURE_SECRET>` (réponse
  `{ deleted }`). Échec = effacement à rejouer (même traitement que les autres sous-systèmes ; ne pas
  bloquer l'effacement d'Orqea sur une panne du Pod, mais le journaliser et réessayer).
- **Export RGPD** : `personalDataExport.js` ajoute une section `pod_conversations` depuis
  `GET {POD_URL}/users/:id/data` (même secret) → `{ conversations: [{ id, userId, agentId, title,
  createdAt, updatedAt, messages: [{ role, text, createdAt }] }] }`.
- **`Docs/RGPD.md`** : ajouter la ligne « Conversations avec les agents du Pod (questions, réponses ;
  ni jeton ni résultat d'outil) | base du Pod | **90 jours** (purge du Pod), suppression à la demande, ou
  effacement du compte ».
- **`test-integration/account-erasure.integration.js`** : vérifier que l'appel au Pod est fait (faux Pod).

## 6. Panneau « Demander à Kéa » (front)

Remplace la page `/assistant` (jalon 3). Contrat de la passerelle : `gateway/src/app.ts`.

**Jeton.** Le front obtient un jeton `pod` par `POST /api/pod/token`, le garde **en mémoire** (jamais en
`localStorage`), et en redemande un à l'expiration ou sur un 401 de la passerelle. Un 401 du Pod n'est
**pas** une fin de session Orqea (le front d'Orqea lit tout 401 comme « session expirée ») : le client du
panneau doit l'intercepter avant le gestionnaire global.

**Échanges.**

- `GET /pod/agents` → agents disponibles (`id`, `name`, `description`, `dailyLimit`).
- `POST /pod/agents/kea/chat` `{ message, conversationId? }` → flux SSE : `start` (`conversationId`,
  `runId`), `text` (morceau de réponse), `tool` (`phase: 'start'` avec `label` déjà traduit, ex.
  « consulte vos tâches… », puis `phase: 'end'`), `stopped` (`reason`, `message`), `error` (`code`,
  `message`, `retryable`), `done` (`outcome`, `usage`).
- Avant le flux, réponses JSON : 402 `AI_QUOTA_EXCEEDED` (`message`, `upgradeUrl` → bouton « Voir les
  offres »), 429 `AGENT_DAILY_LIMIT` ou `TOO_MANY_STREAMS`, 503 `MODEL_UNAVAILABLE` / `ORQEA_UNAVAILABLE`
  (`retryable: true` → bouton « Réessayer »), 403 `AGENT_NOT_IN_PLAN`.
- `GET /pod/agents/kea/conversations`, `GET …/conversations/:id`, `DELETE …/conversations/:id` pour la
  liste de l'historique et sa suppression.
- Envoyer un nouveau message dans la même conversation annule l'exécution en cours ; fermer le flux
  aussi.

**Rendu.**

- Markdown sans HTML brut ni image externe. La passerelle ne laisse sortir que des liens vers Orqea
  (les autres deviennent du texte entre accents graves) ; le front applique la même règle en défense.
- **Liens de cartes** : le Pod écrit `https://<orqea>/boards/<boardId>?card=<cardId>`. Le front intercepte
  le clic, extrait `boardId` et `cardId`, et appelle **`openBoard()`**, la seule porte d'entrée d'un board
  (elle gère la phrase de passe) ; jamais de navigation directe. Le format est réglable côté Pod
  (`ORQEA_CARD_URL_TEMPLATE`) si le front préfère un autre schéma.
- Trois suggestions quand la conversation est vide : « Qu'est-ce que j'ai en retard ? », « Par quoi je
  commence aujourd'hui ? », « Qu'est-ce que j'ai raté depuis hier ? ».
- Indicateur d'activité pendant un appel d'outil, avec le `label` reçu.
- Retour visible en moins d'une seconde (état « Kéa réfléchit… » dès l'envoi, avant le premier
  événement).

**Accessibilité.** Panneau ouvrable au clavier depuis toutes les pages, fermeture et piège du focus par
`useModalDismiss` ; annonces par **la région live unique** d'Orqea : « Kéa répond » au premier morceau,
« Réponse terminée » à `done`, jamais le flux lui-même ; `prefers-reduced-motion` respecté.

**Textes.** Tous les libellés du panneau dans les **23 catalogues** d'Orqea (`Docs/I18N.md`) : bouton
« Demander à Kéa », champ, envoyer, arrêter, trois suggestions, « Kéa réfléchit… », « Kéa répond »,
« Réponse terminée », « Réessayer », « Voir les offres », historique, nouvelle conversation, supprimer la
conversation et sa confirmation, conversation vide, erreurs (quota, plafond du jour, indisponible,
session du panneau expirée). Les messages d'erreur et les libellés d'outils renvoyés par le Pod existent
en français et en anglais (`packages/core/src/messages.ts`, `activity` de chaque outil) ; pour les 21
autres langues, le front affiche son propre texte choisi d'après le **code** (jamais le texte du Pod).

## 7. Redirection de `POST /api/assistant/chat`

Le cahier : la route reste en place jusqu'à ce que Kéa passe ses tests, puis elle est redirigée vers lui.
Aujourd'hui (`GET /api`) : corps `{ messages: [{ role: 'user' | 'assistant', content }], locale?: 'fr' |
'en' }`, réponse `{ text, proposals, stopped }`, jamais d'écriture, `stopped: 'max_iterations'` = réponse
tronquée, fonctionnalité `aiAgents` + quota mensuel.

Une fois le panneau livré, la route devient un **adaptateur** dans `backend/src/assistant/` pour les
clients restants et pour la non-régression :

1. Authentification inchangée (session ou PAT). **Retirer `requireAiExecution`** de la route : c'est le
   Pod qui décompte (§ 3), sinon chaque question compterait deux fois.
2. Frapper un jeton `pod` pour `req.user` (même fonction que `POST /api/pod/token`, appel interne).
3. `POST {POD_URL}/agents/kea/chat` avec `message` = le dernier message `user` de `messages`.
4. Lire le flux : concaténer les `text` ; `proposals: []` en V1 (les événements `proposal` en V2) ;
   `stopped` = `reason` de l'événement `stopped` (`max_iterations` garde son sens ; `token_budget`,
   `time_budget`, `output_truncated` sont nouveaux), `null` sinon ; un événement `error` → 503 avec le
   même corps d'erreur qu'aujourd'hui.
5. Relayer les refus d'avant flux avec les **codes et statuts actuels** de l'assistant (quota, plan).
6. Supprimer la conversation créée (`DELETE /agents/kea/conversations/:id`) : l'assistant actuel est sans
   état côté serveur, l'adaptateur aussi.

**Écarts à trancher** avant de brancher l'adaptateur :

- **Historique.** L'assistant reçoit toute la conversation à chaque appel ; la passerelle la garde
  elle-même (`conversationId`) et n'accepte pas d'historique fourni par le client (un historique écrit par
  le client serait une voie d'injection). Si `backend/test/assistant/` contient des échanges à plusieurs
  tours, il faut soit ajouter au socle une entrée d'historique bornée réservée à une route de service,
  soit réécrire ces tests sur `conversationId`. Par défaut : un seul tour par appel.
- **Langue.** Le Pod prend la langue du profil (`GET /api/user/me`), pas le `locale` du corps. Si un
  client envoie un `locale` différent du profil, la réponse change de langue.
- **Durée.** La réponse JSON arrive à la fin du flux : délai de lecture de l'adaptateur ≥ 130 s.

## 8. Portage depuis `backend/src/assistant/` et non-régression

Le cahier (jalon 1) veut que la configuration de Kéa soit « reprise de `backend/src/assistant/` ». Ce
code n'était pas lisible depuis ce dépôt : Kéa V1 a été écrit d'après le cahier, la documentation
`GET /api` et les outils du serveur MCP. Quand le code sera lisible :

1. **Outils.** Mettre en regard chaque outil de lecture de l'assistant (dont `search_cards`) et l'outil de
   Kéa correspondant ; tout filtre SQL de l'assistant (boards chiffrés exclus, cartes archivées, bornes)
   doit exister dans la route `/api/mcp` lue par le Pod ou dans le normaliseur du Pod. Un outil de
   l'assistant sans équivalent : l'ajouter au socle (`packages/tools`), avec sa sonde de cloisonnement.
2. **Prompt.** Reprendre dans `agents/kea/prompt.md` ce que le prompt de l'assistant a appris en
   production et qui manque (formats de date, cas limites), sans toucher à la base du cahier, que
   `agents/kea/test/config.test.ts` vérifie mot pour mot.
3. **Propositions.** Les propositions de l'assistant (`proposals`) sont la V2 de Kéa (`propose_*`,
   `packages/proposals`) : rien à porter en V1, mais noter leur forme pour que l'adaptateur la rende à
   l'identique en V2.
4. **Questions de référence.** Ajouter aux 30 questions de `evals/kea/questions.ts` les questions réelles
   que les tests de l'assistant couvrent et que Kéa ne couvre pas encore.
5. **Non-régression.** Faire passer `backend/test/assistant/` contre l'adaptateur (§ 7) branché sur un Pod
   de test (faux modèle scripté : `createScriptedProvider` du socle). Un test qui vérifie un détail
   d'implémentation de l'ancien assistant (requête SQL, nom d'outil interne) est réécrit sur le
   comportement ; un test de comportement qui échoue est un défaut de Kéa, à corriger dans ce dépôt.

## Recette de Kéa V1

| Critère du cahier | Côté Pod (ce dépôt) | Côté Orqea |
| --- | --- | --- |
| Les sept cas d'usage fonctionnent sur le board de démo | conversations scriptées vertes (`agents/kea/test/conversations.test.ts`) ; eval `reference.eval.ts` à lancer avec un modèle (cible 90 %) | — |
| Cloisonnement et injection sans exception | sondes sans modèle vertes (faux Orqea) ; evals `isolation.eval.ts` et `injection.eval.ts` à lancer avec un modèle (10 rejeux, 0 fuite, 0 appel non demandé) | sondes à relancer contre la recette (§ 2) |
| Aucun outil d'écriture, `orqea_api` absent | vérifié par `agents/kea/test/config.test.ts` | — |
| Chaque carte citée a un lien valide | vérifié (liens produits par les outils, contrôlés par les evals) | `openBoard()` sur le lien (§ 6) |
| Le quota du plan s'applique et son message s'affiche | relais 402 + `upgradeUrl` testé | `POST /api/pod/ai-executions` (§ 3), affichage (§ 6) |
| Cible de réactivité | mesurable avec les evals (durée par question dans `evals/kea/.results/`) | mesure en recette, derrière nginx (§ 4) |
| `/api/assistant/chat` redirigée vers Kéa | — | adaptateur (§ 7) |
| Non-régression `backend/test/assistant/` | — | § 8 |

## Écarts au cahier de Kéa

- **Outil `list_board_tasks`** (ajouté au socle) : le cas « Résumé d'un board » demande toutes les cartes
  d'un board ; aucun outil V1 du cahier ne les donne (`list_my_tasks` ne rend que les cartes assignées).
  Kéa a donc onze outils de lecture au lieu de dix. Le catalogue interdit `all` sur `list_my_tasks` :
  seules les cartes d'**un** board visible peuvent être listées en entier.
- **`GET /api/user/me`** au lieu de `GET /api/me` (nom du cahier) : c'est la route que documente
  `GET /api`.
