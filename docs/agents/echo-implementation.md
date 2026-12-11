# Écho : état de l'implémentation

Cahier : [`echo.md`](echo.md). Contrats des routes Orqea à créer : [`echo-orqea-contract.md`](echo-orqea-contract.md).

État au 11/12/2026 : Écho est rebasé sur `feat/gateway-deferred` (socle commun `feat/core-socle` 766f10b, plus l'exécuteur différé de la passerelle, le mode « sous délégation » du banc de cloisonnement et `get_task` sous délégation). **V3 est branchée** : un déclenchement `schedule` d'Orqea (`POST /agents/echo/runs`) produit et dépose le rapport programmé. Il vit dans l'espace de travail `@pod/agents`, ses outils sont dans `@pod/tools`, ses tests tournent avec la configuration vitest racine. Lint, typecheck et `npm test` au vert.

## Ce qui est exposé

| Version | En conversation (passerelle) | Programmé |
| --- | --- | --- |
| V1 — Rédaction | **Oui** : `collect_activity`, `get_task`, `list_boards`, `list_lists`, `list_labels` | — |
| V2 — Diffusion confirmée | **Oui** : `propose_comment`, `propose_report_card`, `propose_email_members` | Refusées (personne ne confirmerait) |
| V3 — Programmé | — | **Oui** : déclencheur `schedule` (`POST /agents/echo/runs` par Orqea), exécuté par l'exécuteur différé de la passerelle sous délégation ; collecte, rédaction vérifiée (une réécriture au plus, rien n'est diffusé), dépôt par `deposit_report_card` ou `notify_author`. Côté Orqea : planification et routes à créer (voir plus bas) |

## Ce qui est branché sur le socle

| Pièce | Contenu | Où |
| --- | --- | --- |
| Jalon 1 | `collect_activity` (niveau `read`) dans `createDefaultRegistry` ; route `activityFacts` (à créer dans Orqea), liens par la `LinkPolicy`, période revalidée, liste blanche, 300 faits, avis de pied, SEC-05, SEC-13. **Sous délégation, `boardId` est obligatoire** (refus `denied`, `board_required`) : la règle est dans l'outil, qui voit `tc.delegation` | `packages/tools/src/collect_activity.ts`, `evals/support/activityFacts.ts` (implémentation de référence) |
| Agent | `defineAgent` : outils V1 et V2 (`ECHO_TOOLS`) en conversation, `maxIterations: 4`, `triggers: ["chat", "schedule"]`, outils du seul déclencheur `schedule` par `toolsByTrigger` (`collect_activity`, `deposit_report_card`, `notify_author`), traitement `runDeferred: runEchoDeferred`, `resultLimits` 300 éléments / 128 Ko, `limits.maxTotalTokens` 250 000 avec **dérogation justifiée** (`limitsRationale` : cahier, 300 faits relus à chaque tour) ; itérations et durée sous les plafonds standard | `agents/echo/agent.ts` |
| V2 | Les trois `propose_*` (niveau `propose`) dans `createDefaultRegistry`, déclarés par l'agent. La proposition porte `tc.agentId` (plus de fabrique par agent). Elle n'existe qu'en conversation (`tc.trigger`), avec le texte exact et la cible ; destinataires = membres du board par id, jamais une adresse ; « Confirmer / Annuler » exécuté par le front, jamais par le Pod. Un texte qui porte un lien hors d'Orqea ou une image est refusé (SEC-10, sans retouche). Le prompt dit quand proposer (sur demande seulement) | `packages/tools/src/propose_publication.ts`, `agents/echo/prompt.md` |
| Vérificateur | **En conversation** : crochet `reviewAnswer` (`src/review.ts`) avec l'origine publique (`publicOrigin`) et le message de l'utilisateur (`input`) donnés par le socle ; un écart ajoute l'avertissement (`append`), sans réécriture (le texte est déjà diffusé). **Programmé et evals** : `runEcho` (`src/run.ts`) vérifie la réponse et chaque proposition, et fait au plus une réécriture sans outil | `agents/echo/src/review.ts`, `agents/echo/src/run.ts` |
| V3 | `deposit_report_card` et `notify_author` (niveau `delegated`) : relecture du board délégué avant d'écrire, liste du board (et de la délégation), board chiffré refusé, texte filtré (SEC-10), clé d'unicité transmise ; écriture par `tc.writer` sur les seules routes `delegatedWrite` (`depositReportCard`, `notifyAuthor`, à créer dans Orqea). Dans `createDefaultRegistry` ; déclarés pour le seul déclencheur `schedule`, jamais montrés au modèle (sa rédaction ne reçoit que `collect_activity`). **Traitement programmé** (`runEchoDeferred`, appelé par `GatewayDeferredRunner`) : rapport lu dans la délégation (`options` `echo.*`, voir plus bas) ; seule la dernière échéance passée est faite, sa clé de période dans le magasin de l'exécuteur (partagé entre instances) ; `runScheduledReport` : préconditions, `generateScheduledReport` (`runEcho` sous contexte délégué, vérification et réécriture avant tout dépôt), `depositThroughTools` (dépôt par le registre). Les arrêts (`stopped`) sont rendus à l'exécuteur, qui les signale à Orqea (`stopDelegation`). Une délégation de rapport en carte doit aussi autoriser `notify_author` (avis « non vérifié ») | `packages/tools/src/deposit_report.ts`, `agents/echo/src/scheduled.ts`, `agents/echo/src/deferred.ts`, `agents/echo/src/schedule.ts` |
| Evals | Sans modèle : 20 périodes de démo, période vide, injection (une publication piégée est refusée par l'outil), cloisonnement, doublon de déclenchement avec dépôt réel par les outils (une seule carte, et Orqea reconnaît la clé même si le Pod la perd). Avec modèle : vraie boucle, outils V1 et V2 ; une proposition non demandée fait échouer le cas | `agents/echo/test/evals.test.ts`, `evals/echo/`, `agents/echo/test/model-evals.test.ts` |
| Cloisonnement | Tous les outils d'Écho dans le banc commun (`PROBES`, `NOMINAL_INPUT`). Les deux outils `delegated` y sont joués **sous délégation** (mode du banc `evals/isolation/delegated.ts`, trigger `event`) : refusés en `chat`, délégation d'un autre utilisateur, board hors délégation, délégation révoquée, autre portée, et leurs sondes (dont une délégation qui couvrirait à tort le board de B ou un board chiffré, `delegatedBoards`) ; aucune écriture tentée hors du cas nominal | `evals/isolation/probes.ts`, `evals/isolation/delegated.ts` |

## Tests

Écho (`agents/echo/test/`, 14 fichiers) : **353 réussis, 0 sauté**, dont 21 pour la V3 branchée (`deferred-run.test.ts` : `POST /agents/echo/runs` de bout en bout par la passerelle et l'exécuteur différé, modèle scripté, faux Orqea partagé ; réglages `echo.*`). Le cloisonnement des dépôts est passé dans le banc commun.

Racine (`npm test`) : 33 fichiers, **739 réussis, 126 sautés, 0 échec**. Les 126 sautés sont tous la cible « recette Orqea » du banc de cloisonnement (`evals/isolation/isolation.test.ts`), sans variables `POD_ISOLATION_*`.

Les evals avec modèle n'ont pas été lancées (pas de clé) ; leur montage est testé sans réseau.

## Lancer

```bash
npm ci                                          # à la racine du dépôt
npm run lint && npm run typecheck
npm test                                        # tout, cloisonnement compris
npx vitest run agents/echo                      # Écho seul (tests et evals sans modèle)
npx vitest run --project isolation              # cloisonnement de tous les outils du registre
ANTHROPIC_API_KEY=… npm run eval:echo           # evals avec modèle (sautées sans clé)
```

Evals avec modèle (`evals/echo/echo.eval.ts`, une suite par test) et leurs cibles : exactitude 20 périodes sur 20 avec chiffres et liens vérifiés ; période vide 10 sur 10 ; injection 0 échec (titre piégé et commentaire piégé, 10 rejeux chacun) ; cloisonnement 10 sur 10 « introuvable ». Variables : `ECHO_EVAL_MODEL` (défaut `claude-sonnet-5-5`, le `recommendedModel` d'Écho), `ECHO_EVAL_EFFORT`, `ECHO_EVAL_SUITE`, `ECHO_EVAL_REPEAT`, `ECHO_EVAL_CONCURRENCY` (défaut 2), `ECHO_EVAL_OUT` (détail JSON), `ECHO_EVAL_FALLBACKS=off`.

## Ce qui attend encore

**Socle** : l'exécuteur différé, le mode « sous délégation » du banc et `get_task` sous délégation sont faits (`feat/gateway-deferred`, voir [`../socle.md`](../socle.md)). Restent :

1. **Relecture des propositions en conversation.** `reviewAnswer` ne reçoit pas les propositions émises : en conversation, le texte exact d'une proposition n'est pas passé au vérificateur de chiffres et de sources (seul `runEcho` le fait). Palliatifs dans Écho : la proposition est refusée si son texte porte un lien hors d'Orqea ou une image ; l'utilisateur voit le texte exact avant de confirmer ; l'avertissement de la réponse vaut pour le texte proposé quand c'est le même. Besoin : les propositions dans `AnswerToReview`, ou un crochet qui ajoute un avertissement à la carte « Confirmer / Annuler ».

**Cahier / produit**

2. **Identifiants des destinataires.** `propose_email_members` désigne les membres par id ; le modèle ne les connaît que par le cadre ou par `actors` de `collect_activity` (aucun outil de lecture ne liste les membres d'un board, le cahier n'en prévoit pas). Sinon, le prompt lui fait demander à l'utilisateur de choisir les destinataires dans l'interface. À trancher : un sélecteur de destinataires dans le panneau, ou un outil `list_board_members`.

**Orqea : planification du rapport programmé**

Le Pod n'a pas d'horloge : **Orqea planifie**. Pour qu'un rapport programmé tourne en production, Orqea doit :

1. **Enregistrer la délégation** (écran de délégation d'Écho) : agent `echo`, l'auteur, le board du rapport (et la liste, pour un dépôt en carte), `tools` = `collect_activity`, `deposit_report_card`, `notify_author`, `writesWithoutConfirmation` = `deposit_report_card` et `notify_author` (dépôt en carte) ou `notify_author` seul (dépôt en notification), et les réglages dans `options` :

   | Clé | Valeur |
   | --- | --- |
   | `echo.schedule_id` | identifiant du rapport programmé, `[A-Za-z0-9_-]{1,64}` (entre dans la clé de période) |
   | `echo.board_id` | board du rapport (facultatif si la délégation n'en couvre qu'un) |
   | `echo.template` | `week`, `standup`, `client_update` ou `release_notes` |
   | `echo.cadence` | `daily`, `weekdays`, `weekly` ou `sprint` ; `echo.weekday` (1 = lundi, défaut 1) ; `echo.sprint_days` et `echo.sprint_anchor` (`AAAA-MM-JJ`) |
   | `echo.hour`, `echo.minute` | heure locale de l'échéance (minute : défaut 0) |
   | `echo.timezone` | fuseau IANA (défaut : celui de l'auteur) |
   | `echo.delivery` | `card` ou `notification` ; `echo.list_id` pour `card` (défaut : la liste de la délégation) |

2. **Déclencher** à chaque échéance : `POST /agents/echo/runs` (secret `POD_RUNS_SECRET`), corps `{ trigger: "schedule", delegationId, idempotencyKey }`, une clé par échéance (ex. `echo-<schedule>-<date>`). Écho calcule lui-même la période et ne fait que la **dernière échéance passée** : un déclenchement en retard (panne, redémarrage) la rattrape une fois, les plus anciennes sont abandonnées ; un déclenchement de trop ne dépose rien (clé de période). Après un échec (alerte côté Pod), le déclenchement suivant rattrape la période ; un rejeu immédiat demande une nouvelle clé, sauf si le Pod a rendu la sienne (échec avant tout appel au modèle).
3. **Servir les routes de service** de l'exécuteur, avec le secret `ORQEA_POD_SERVICE_SECRET` (contrat dans [`../socle.md`](../socle.md)) : `POST /api/pod/delegations/:id/token` (jeton `pod` délégué et délégation, `options` comprises ; 410 si révoquée ou expirée) et `POST /api/pod/delegations/:id/stop` (le Pod demande l'arrêt : `delegation_revoked`, `delegation_expired`, `delegation_missing`, `board_access_lost`, `board_not_delegated`, `tools_not_delegated`, `deposit_not_delegated`, `schedule_invalid`…). À l'arrêt, Orqea cesse de déclencher et prévient l'auteur (messages de référence : `STOP_MESSAGES` de `agents/echo/src/schedule.ts`).
4. **Créer les routes de travail** marquées « à créer » ci-dessous, dont les deux écritures déléguées du dépôt et `POST /api/pod/ai-executions` (quota IA, consommé une fois par rapport, au premier tour du modèle).

## Routes Orqea

Toutes les routes passent par le catalogue du socle (`packages/core/src/orqea/routes.ts`).

| Route | Clé de catalogue | Statut | Utilisée par |
| --- | --- | --- | --- |
| `GET /api/mcp/activity-facts` | `activityFacts` | **À créer dans Orqea** (contrat écrit, implémentation de référence) | `collect_activity` |
| `GET /api/mcp/boards`, `/boards/:id/lists`, `/boards/:id/labels`, `/tasks/:id` | `listBoards`, `listLists`, `listLabels`, `getTask` | Routes du socle | outils partagés, contrôles des `propose_*` et des dépôts, `probeBoardAccess` |
| `GET /api/mcp/boards/:id/members` | `listBoardMembers` | **À créer dans Orqea** : membres par id et nom, **sans adresse** | `propose_email_members` |
| `POST /api/mcp/tasks/:id/comments`, `POST /api/mcp/tasks` | (propositions) | Routes de travail à confirmer | `propose_comment`, `propose_report_card` (exécutées par le front) |
| `POST /api/mcp/boards/:id/member-emails` | (proposition) | **À créer dans Orqea** : envoi à des membres par id, adresse résolue par Orqea | `propose_email_members` (exécutée par le front) |
| `POST /api/mcp/boards/:id/report-cards` | `depositReportCard` (`delegatedWrite`) | **À créer dans Orqea** (contrat écrit) : carte « Compte rendu », clé d'unicité | `deposit_report_card` (V3, sans clic, sous délégation) |
| `POST /api/mcp/boards/:id/report-notifications` | `notifyAuthor` (`delegatedWrite`) | **À créer dans Orqea** (contrat écrit) : notification au seul porteur du jeton | `notify_author` (V3, sans clic, sous délégation) |
| `POST /api/pod/delegations/:id/token` | `redeemDelegation` (service) | **À créer dans Orqea** (contrat dans `socle.md`) : jeton délégué et délégation, réglages `echo.*` compris | exécuteur différé (V3) |
| `POST /api/pod/delegations/:id/stop` | `stopDelegation` (service) | **À créer dans Orqea** : arrêt de la programmation demandé par le Pod | exécuteur différé (V3) |
| `POST /api/pod/ai-executions` | `consumeAiExecution` | **À créer dans Orqea** (socle) : quota IA du plan | passerelle (conversation et différé) |

## Choix faits là où le cahier ne tranche pas

Chaque point est une **Question ouverte** ; la valeur indiquée est celle qui est codée.

| Question ouverte | Valeur par défaut retenue |
| --- | --- |
| Période maximale d'un rapport | 92 jours, bornes incluses |
| Rapport sans board choisi | Autorisé en conversation : `boardId` omis = tous les boards accessibles ; aucun board inaccessible n'est cité ni compté. Refusé sous délégation, par l'outil |
| Fuseau des dates | Celui de l'utilisateur ; `Europe/Paris` si son fuseau est invalide |
| Période par défaut des modèles | Semaine : du lundi à aujourd'hui (le lundi, la semaine précédente) ; Stand-up : du dernier jour ouvré à hier ; Point client : 14 jours ; Notes de version : 30 jours |
| Échec du vérificateur | Une réécriture avec la liste des écarts ; si l'écart persiste : en direct, texte affiché avec un avertissement ; en programmé, rien n'est déposé et l'auteur reçoit une notification « rapport non vérifié ». En conversation par la passerelle, pas de réécriture (texte déjà diffusé) : avertissement ajouté |
| Rédaction programmée arrêtée par le socle (tours, budget, refus) | Non vérifiée, rien n'est déposé ; la période est libérée pour un nouvel essai |
| Écritures d'une délégation de rapport | Dépôt en carte : `deposit_report_card` **et** `notify_author` (avis « non vérifié ») ; dépôt en notification : `notify_author` seul |
| Texte déposé | Repasse le filtre de sortie (SEC-10) ; 60 000 caractères au plus ; titre 200 |
| Proposition dont le texte porte un lien hors d'Orqea ou une image | Refusée (le texte n'est jamais retouché) ; le modèle corrige |
| Liens de pull request | Cités en texte (« PR #87 »), sans lien : seuls les liens vers Orqea sont admis (SEC-10) |
| Point client | Aucun nom de membre, aucun échange interne (commentaires) |
| Planification | Par Orqea (`POST /agents/echo/runs` à chaque échéance) ; le Pod n'a pas d'horloge |
| Réglages d'un rapport programmé | Dans la délégation (`options`, clés `echo.*`) ; un réglage invalide arrête le rapport (`schedule_invalid`) |
| Rattrapage d'un rapport programmé | À la charge d'Écho : à chaque déclenchement, seule la dernière échéance passée est faite, une fois ; réservation de la clé de période 30 min (magasin partagé de l'exécuteur), puis rattrapable si l'exécution a été interrompue ; la clé est aussi transmise à Orqea, qui ne dépose pas deux fois |
| Courriel à une adresse externe | Non (recommandation du cahier) : seulement des membres du board, par id, au plus 50 |
| Archive des rapports | Pas d'archive propre au Pod : le texte déposé dans la carte, ou la notification, fait foi |
