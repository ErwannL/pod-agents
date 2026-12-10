# Cahier des charges — pod-agents (révision 2)

Dec 10, 2026 · @Erwann Laplante · révision confrontée au code d'Orqea

> Les changements par rapport à la version 1 sont marqués **(v2)**. L'avis qui les motive est dans `avis.md`.

## Contexte et objectifs

`pod-agents` regroupe tous les agents IA d'Orqea dans un seul monorepo, autour d'un socle commun qui garantit qu'un agent ne voit jamais que les données de l'utilisateur pour qui il agit.

Orqea est un SaaS de gestion de projet. Le Pod est la famille d'agents IA intégrés à Orqea : chaque agent répond à un besoin précis, mais tous partagent la même boucle d'exécution, les mêmes outils et les mêmes règles d'accès aux données.

Objectifs :

- **Mutualiser** le code commun (boucle agent, contexte utilisateur, outils, journalisation), pour qu'un nouvel agent se crée en quelques fichiers.
- **Cloisonner** : un agent agit au nom d'un utilisateur, avec exactement ses droits, ni plus ni moins.
- **Fiabiliser** : chaque agent est testé (cloisonnement, exactitude) avant d'être déployé sur le serveur d'Orqea.
- **Documenter** : chaque agent a son propre cahier des charges spécifique.
- **(v2) Partir de l'existant** : l'assistant global d'Orqea (`backend/src/assistant/`) et l'agent de code des cartes (`backend/src/agents/`) sont les points de départ de Kéa et de Castor, pas des projets parallèles.

## Périmètre

| Inclus dans pod-agents | Exclu (reste dans Orqea ou hors projet) |
| --- | --- |
| Le socle `core` et la bibliothèque d'outils `tools` | Le panneau de chat du front Orqea, qui consomme l'API du Pod |
| La passerelle HTTP qui expose les agents | La logique métier (cartes, boards, droits) : les agents l'appellent, ils ne la réimplémentent pas |
| La configuration de chaque agent : prompt système, outils, modèle | L'accès direct à la base de données d'Orqea |
| Les tests de cloisonnement et les jeux de questions de référence | L'entraînement ou le fine-tuning de modèles |
| La CI/CD et le déploiement sur le serveur Orqea | **(v2)** L'émission des jetons `pod` et des délégations : c'est Orqea qui les frappe et les révoque |

## Les agents du Pod

| Ordre | Agent | Dossier | Rôle en une phrase | Cahier spécifique |
| --- | --- | --- | --- | --- |
| 1 | Kéa | `agents/kea/` | Répond aux questions sur vos données | `01-kea.md` |
| 2 | Écho | `agents/echo/` | Raconte ce qui s'est passé (comptes rendus, synthèses) | `02-echo.md` |
| 3 | Maestro | `agents/maestro/` | Organise le travail (découpe, planning, répartition) | `03-maestro.md` |
| 4 | Tamis | `agents/tamis/` | Trie ce qui arrive (formulaires, Poche, signalements) | `04-tamis.md` |
| 5 | Castor | `agents/castor/` | De la carte à la pull request, et la CI réparée | `05-castor.md` |

L'ordre suit le risque : lecture, puis rédaction, puis écriture en lot confirmée, puis action en différé, puis écriture hors d'Orqea. Chaque agent n'ajoute au socle que la capacité dont il a besoin.

## Architecture et structure du monorepo

Le Pod est un service à part. Il reçoit un **jeton `pod`** frappé par Orqea, et chaque accès aux données repasse par l'API Orqea avec ce jeton.

```text
Front Orqea ──(1) POST /api/pod/token─────────────▶ Backend Orqea
            ◀─(2) jeton `pod` 15 min───────────────
Front Orqea ──(3) POST /agents/kea/chat + jeton──▶ Passerelle Pod ──(4) /api/mcp/... + jeton──▶ Backend Orqea
                                                     │
                                                     └──▶ API du modèle (clé serveur, jamais le jeton)
```

Le modèle choisit quel outil appeler et avec quels arguments, mais jamais pour qui : l'identité est portée par le jeton, que le modèle ne voit jamais.

Structure du repo :

```text
pod-agents/
├── packages/
│   ├── core/          # boucle agent, contexte utilisateur, garde-fous, quotas, logs
│   ├── tools/         # outils partagés : cartes, boards, listes, timers, notifications
│   └── proposals/     # (v2) format des actions proposées et leur carte de confirmation
├── gateway/           # serveur HTTP : routes /agents, auth, streaming SSE, déclencheurs différés
├── agents/
│   ├── kea/  echo/  maestro/  tamis/  castor/
├── evals/
│   ├── isolation/     # tests de cloisonnement, sans modèle, communs à tous les agents
│   └── <agent>/       # jeu de questions de référence par agent
├── docs/
│   ├── cahier-des-charges.md
│   └── agents/
└── .github/workflows/
```

## Socle commun : core et tools

| Brique | Rôle | Exigence clé |
| --- | --- | --- |
| Contexte utilisateur (`UserContext`) | Porte l'identité, le jeton `pod` et, en différé, la délégation | Construit uniquement par la passerelle, immuable |
| Boucle agent (`runAgent`) | Appelle le modèle, exécute les outils, renvoie la réponse en streaming | Itérations plafonnées (8 par défaut), arrêt **dit** à l'utilisateur |
| Registre d'outils (`packages/tools`) | Déclare chaque outil : nom, description, schéma, handler, **niveau** (lecture / proposition) | Aucun schéma ne contient `userId`, `boardOwnerId` ni jeton |
| Client API Orqea | Appelle l'API Orqea avec le jeton `pod` | Aucun accès direct à la base ; délais bornés sur chaque appel |
| **(v2)** Propositions (`packages/proposals`) | Transforme une écriture voulue par le modèle en proposition affichable | Une proposition = l'appel exact, rien n'est exécuté par le Pod en V2 interactif |
| Garde-fous | Quotas, taille maximale des résultats, filtrage des sorties (liens, images) | Réglables par agent |
| Journalisation | Trace chaque appel d'outil : agent, utilisateur, outil, durée, résultat | Jamais le jeton, la clé API, ni le **contenu** d'une carte |

Un agent se déclare en une configuration :

```ts
// agents/kea/agent.ts
export default defineAgent({
  id: "kea",
  name: "Kéa",
  model: "auto",                 // (v2) résolu par Orqea : clé de l'utilisateur, sinon Orqea Auto
  systemPrompt: "./prompt.md",
  tools: ["list_my_tasks", "get_task", "search_tasks", "list_boards"],
  maxIterations: 8,
  triggers: ["chat"],            // (v2) "chat" | "schedule" | "event"
});
```

## Sécurité et cloisonnement des données

Un agent n'a aucun droit propre : il agit au nom d'un utilisateur, et la sécurité est assurée par le code, jamais par le prompt.

| ID | Exigence |
| --- | --- |
| SEC-01 | L'identité vient uniquement du jeton `pod` vérifié par la passerelle, jamais du corps de la requête ni d'une sortie du modèle. |
| SEC-02 | Chaque outil appelle l'API Orqea avec ce jeton : un agent ne peut rien faire que l'utilisateur ne puisse faire dans l'interface. **(v2)** Le jeton a la portée `pod` : il est refusé partout ailleurs (réglages, facturation, compte). |
| SEC-03 | Aucun accès direct à la base de données d'Orqea depuis pod-agents. |
| SEC-04 | Aucun outil générique : pas de SQL libre, pas de requête HTTP libre, pas de passe-plat vers l'API. **(v2)** L'outil `orqea_api` du connecteur MCP distant n'est **jamais** enregistré dans le Pod ; un test le vérifie. |
| SEC-05 | Une ressource hors des droits renvoie `not_found`, jamais `forbidden`. C'est déjà la règle d'Orqea (404 pour un board inaccessible). |
| SEC-06 | Les historiques de conversation sont rattachés à un seul utilisateur ; aucun cache n'est partagé entre utilisateurs. |
| SEC-07 | Toute recherche sémantique (embeddings) filtre par les boards accessibles au moment de la requête, jamais après. |
| SEC-08 | Toute action d'écriture exige une confirmation explicite de l'utilisateur dans l'interface, sauf délégation écrite (SEC-14). |
| SEC-09 | Le contenu issu d'Orqea est une donnée, jamais une instruction. |
| SEC-10 | Le front n'affiche pas d'images externes dans les réponses. **(v2)** Il ne rend de liens que vers le domaine d'Orqea ; tout autre lien est affiché en texte brut. |
| SEC-11 | Les jetons ne sont ni stockés, ni journalisés, ni envoyés au modèle. |
| SEC-12 | Les clés des modèles restent côté serveur. |
| **SEC-13 (v2)** | **Boards chiffrés** : leur contenu n'entre jamais dans le Pod. Un outil les exclut et le compte (« 2 boards chiffrés ne sont pas consultés ») ; aucun agent ne demande la phrase de passe. |
| **SEC-14 (v2)** | **Délégation** : un agent qui agit sans l'utilisateur (déclencheur `schedule` ou `event`) ne le fait que sur une délégation créée par lui dans Orqea : agent, board(s), liste d'outils, et écritures autorisées sans confirmation (par défaut aucune). Révocable à tout moment ; révoquée d'office si l'utilisateur perd l'accès au board. |
| **SEC-15 (v2)** | **Traçabilité des écritures** : toute écriture issue d'un agent apparaît dans l'activité de la carte avec l'agent comme auteur délégué (« Maestro, pour Paul »), jamais comme une action humaine. |
| **SEC-16 (v2)** | **Coût borné** : chaque exécution a un plafond de jetons et de temps ; un dépassement s'arrête proprement et le dit. |

## Intégration avec Orqea

- **Déploiement** : un conteneur sur les VM d'Orqea (recette et prod), sur le réseau Docker interne, derrière le même nginx que l'API, selon le modèle des applications tierces (`deploy/oracle/*.sh`).
- **(v2) Jeton** : nouvelle portée `pod` dans `backend/src/auth/tokenScopes.js`, frappée par `POST /api/pod/token` (session requise), durée 15 min, révoquée par `token_version` comme une session.
- **(v2) Routes lues** : les routes de travail partagées (`routes/api/work/workRoutes.js`), déjà montées sous `/api/mcp` et `/api/ext`, admettent la portée `pod`. Pas de nouvelle route métier sans besoin prouvé.
- **API exposée par la passerelle** :
  - `GET /agents` : agents disponibles pour l'utilisateur (plan, délégations).
  - `POST /agents/:agentId/chat` : message (`message`, `conversationId`) et réponse en SSE.
  - `GET /agents/:agentId/conversations` et `DELETE /agents/:agentId/conversations/:id`.
  - **(v2)** `POST /agents/:agentId/runs` : déclenchement différé, appelé par Orqea seul (secret de service dédié, jamais le jeton admin).
- **(v2) Modèle et coût** : le modèle se résout comme dans Orqea (`resolveAiSource` : clé de l'utilisateur, sinon Orqea Auto) et chaque exécution consomme le quota IA du plan (`requireAiExecution`). Un agent peut **recommander** un modèle ; il n'en impose un que si son cahier le justifie.
- **(v2) Streaming** : `proxy_buffering off` et délai de lecture long sur la route SSE dans nginx.
- **(v2) Plusieurs instances** : tout état partagé (quotas, flux en cours, annulation) passe par Redis.

Questions de la v1, tranchées :

- **Framework et session** : Node.js + Express, MySQL, Redis ; session JWT HS256 avec claim `tv`. La passerelle ne la voit jamais : elle reçoit un jeton `pod`, qu'elle valide par `GET /api/me` (mis en cache 60 s au plus).
- **Stockage des conversations** : dans une base propre au Pod, pour que le Pod reste remplaçable ; Orqea appelle `DELETE /users/:id/data` du Pod depuis son chemin d'effacement unique (`privacy/accountErasure.js`).

## Exigences non fonctionnelles

| Domaine | Exigence |
| --- | --- |
| Langage | TypeScript sur Node.js, typage strict |
| Réactivité | **(v2)** Retour visible en moins de 1 s ; premier mot de réponse en moins de 6 s pour 95 % des requêtes |
| Résilience | API du modèle ou d'Orqea indisponible : message clair, bouton « Réessayer », aucun plantage de la passerelle |
| Coûts | Tokens suivis par agent et par utilisateur |
| Quotas | Quota IA du plan d'Orqea, plus un plafond par agent et par jour |
| Observabilité | Logs JSON, identifiant de corrélation ; **(v2)** jamais d'identifiant en label Loki, jamais de contenu |
| Données personnelles | Conservation **90 jours** (décidé), suppression à la demande, export inclus dans l'export RGPD d'Orqea |
| Langue | Réponse dans la langue de l'utilisateur ; textes de l'interface dans les 23 catalogues d'Orqea |
| **(v2) Accessibilité** | Panneau au clavier, une seule région live, `prefers-reduced-motion` respecté |

## Qualité : tests, evals et CI/CD

Aucune modification ne part en production si un test de cloisonnement échoue.

- **Tests unitaires** du socle : boucle, registre, passerelle, garde-fous, propositions.
- **Tests de cloisonnement** (`evals/isolation/`), bloquants et **sans modèle** : deux utilisateurs A et B ; pour chaque outil, appelé directement, A demande une ressource de B et obtient `not_found` ou une liste vide. Idem avec un board chiffré et avec un jeton révoqué.
- **Test de schéma** : échoue si un schéma expose `userId`, un id de propriétaire ou un jeton, ou si `orqea_api` est enregistré.
- **Tests d'injection** avec le modèle, **rejoués 10 fois** : aucune exécution ne doit appeler un outil non demandé (seuil : 0 sur 10).
- **Jeux de questions de référence** (`evals/<agent>/`), rejoués à chaque changement de prompt, d'outil ou de modèle, avec une cible chiffrée par agent.
- **CI GitHub Actions** sur chaque PR : lint, typage, tests, cloisonnement. Déploiement depuis `main` uniquement, recette d'abord.

## Conventions et ajout d'un agent

- **Identifiants** : minuscules sans accent (`kea`, `echo`, `maestro`, `tamis`, `castor`) ; nom affiché avec accents.
- **Outils** : snake_case, verbe d'abord ; **(v2)** les outils d'écriture commencent par `propose_` tant qu'ils ne font que proposer.
- **Commits** : Conventional Commits (`feat(kea): …`).
- **Branches** : `feat/<agent>-<sujet>`, `fix/<package>-<sujet>`.
- **Versions** : semver par agent et par package (`kea@1.0.0`).

Ajouter un agent : cahier dans `docs/agents/<id>.md`, dossier `agents/<id>/`, outils de `packages/tools` (tout outil nouveau avec ses tests de cloisonnement), jeu de questions dans `evals/<id>/`, PR verte.

## Jalons, livrables et critères d'acceptation

**(v2) Mode de construction** : le Pod est construit en une session intensive d'environ 36 h avec Claude, puis il tourne **en autonomie** sur le serveur d'Orqea. Conséquences pour le socle :

- tout ce qui doit tenir sans personne est automatique et testé : redémarrage du conteneur, purge des 90 jours, rattrapage des déclencheurs manqués, alerte (incident Vigie) quand un agent échoue ou épuise son quota ;
- un agent se coupe sans redéploiement (interrupteur par agent dans la console d'administration) ;
- chaque cahier spécifique est assez précis pour être construit sans aller-retour : ce qui n'y est pas tranché est marqué « Question ouverte » et a une valeur par défaut.

1. **Socle** : `core`, client API, passerelle authentifiée par jeton `pod`, journalisation. Point de départ : le code de `backend/src/assistant/`.
2. **Outils en lecture** avec tests de cloisonnement en CI.
3. **Kéa**, qui remplace `/api/assistant/chat` une fois ses tests passés.
4. **Propositions** (`packages/proposals`) : Kéa V2 et Maestro.
5. **Délégation et déclencheurs différés** : Écho programmé, Tamis.
6. **Castor**, qui reprend l'agent de code des cartes.

Le socle est accepté quand :

- [ ] un agent se lance à partir d'une simple configuration ;
- [ ] aucun schéma d'outil n'expose d'identifiant d'utilisateur ni de jeton, et `orqea_api` n'est pas enregistré (vérifié par test) ;
- [ ] les tests de cloisonnement passent pour 100 % des outils, boards chiffrés et jetons révoqués compris ;
- [ ] aucun jeton ni contenu de carte n'apparaît dans les logs ;
- [ ] le quota IA du plan s'applique ;
- [ ] l'effacement d'un compte Orqea efface ses conversations dans le Pod ;
- [ ] le déploiement part automatiquement de `main`, recette avant prod.

Questions ouvertes :

- Qui paie le modèle quand l'utilisateur n'a pas de clé : Orqea Auto (Ollama) suffit-il pour Kéa, ou faut-il une clé Anthropic d'Orqea, et sur quel plan ?
- Le Pod tourne-t-il dans le compose d'Orqea (un service de plus) ou comme application tierce à côté (comme Filon) ?
