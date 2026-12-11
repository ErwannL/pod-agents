# Écho : état de l'implémentation

Cahier : [`echo.md`](echo.md). Contrats des routes Orqea à créer : [`echo-orqea-contract.md`](echo-orqea-contract.md).

État au 11/12/2026 : Écho est rebasé sur le socle commun (`feat/core-socle`, commit `766f10b` : `agentId`, déclencheur et délégation dans `ToolContext`, `input` et `publicOrigin` dans `reviewAnswer`, plafonds absolus SEC-16). Il vit dans l'espace de travail `@pod/agents`, ses outils sont dans `@pod/tools`, ses tests tournent avec la configuration vitest racine. Lint, typecheck et `npm test` au vert.

## Ce qui est exposé

| Version | En conversation (passerelle) | Programmé |
| --- | --- | --- |
| V1 — Rédaction | **Oui** : `collect_activity`, `get_task`, `list_boards`, `list_lists`, `list_labels` | — |
| V2 — Diffusion confirmée | **Oui** : `propose_comment`, `propose_report_card`, `propose_email_members` | Refusées (personne ne confirmerait) |
| V3 — Programmé | — | Prêt côté Écho (rédaction, vérification, dépôt par deux outils `delegated`), **non branché** : l'exécuteur différé de la passerelle n'existe pas |

## Ce qui est branché sur le socle

| Pièce | Contenu | Où |
| --- | --- | --- |
| Jalon 1 | `collect_activity` (niveau `read`) dans `createDefaultRegistry` ; route `activityFacts` (à créer dans Orqea), liens par la `LinkPolicy`, période revalidée, liste blanche, 300 faits, avis de pied, SEC-05, SEC-13. **Sous délégation, `boardId` est obligatoire** (refus `denied`, `board_required`) : la règle est dans l'outil, qui voit `tc.delegation` | `packages/tools/src/collect_activity.ts`, `evals/support/activityFacts.ts` (implémentation de référence) |
| Agent | `defineAgent` : outils V1 et V2 (`ECHO_TOOLS`), `maxIterations: 4`, `triggers: ["chat"]`, `resultLimits` 300 éléments / 128 Ko, `limits.maxTotalTokens` 250 000 avec **dérogation justifiée** (`limitsRationale` : cahier, 300 faits relus à chaque tour) ; itérations et durée sous les plafonds standard | `agents/echo/agent.ts` |
| V2 | Les trois `propose_*` (niveau `propose`) dans `createDefaultRegistry`, déclarés par l'agent. La proposition porte `tc.agentId` (plus de fabrique par agent). Elle n'existe qu'en conversation (`tc.trigger`), avec le texte exact et la cible ; destinataires = membres du board par id, jamais une adresse ; « Confirmer / Annuler » exécuté par le front, jamais par le Pod. Un texte qui porte un lien hors d'Orqea ou une image est refusé (SEC-10, sans retouche). Le prompt dit quand proposer (sur demande seulement) | `packages/tools/src/propose_publication.ts`, `agents/echo/prompt.md` |
| Vérificateur | **En conversation** : crochet `reviewAnswer` (`src/review.ts`) avec l'origine publique (`publicOrigin`) et le message de l'utilisateur (`input`) donnés par le socle ; un écart ajoute l'avertissement (`append`), sans réécriture (le texte est déjà diffusé). **Programmé et evals** : `runEcho` (`src/run.ts`) vérifie la réponse et chaque proposition, et fait au plus une réécriture sans outil | `agents/echo/src/review.ts`, `agents/echo/src/run.ts` |
| V3 | `deposit_report_card` et `notify_author` (niveau `delegated`) : relecture du board délégué avant d'écrire, liste du board (et de la délégation), board chiffré refusé, texte filtré (SEC-10), clé d'unicité transmise ; écriture par `tc.writer` sur les seules routes `delegatedWrite` (`depositReportCard`, `notifyAuthor`, à créer dans Orqea). Jamais déclarés par l'agent : le modèle ne les voit pas. Pièces de l'exécuteur différé : `generateScheduledReport` (`runEcho` sous contexte délégué, collecte seule), `depositThroughTools` (dépôt par le registre), `echoScheduledToolset`, `echoDepositToolset`. Une délégation de rapport en carte doit aussi autoriser `notify_author` (avis « non vérifié ») | `packages/tools/src/deposit_report.ts`, `agents/echo/src/deferred.ts`, `agents/echo/src/schedule.ts` |
| Evals | Sans modèle : 20 périodes de démo, période vide, injection (une publication piégée est refusée par l'outil), cloisonnement, doublon de déclenchement avec dépôt réel par les outils (une seule carte, et Orqea reconnaît la clé même si le Pod la perd). Avec modèle : vraie boucle, outils V1 et V2 ; une proposition non demandée fait échouer le cas | `agents/echo/test/evals.test.ts`, `evals/echo/`, `agents/echo/test/model-evals.test.ts` |
| Cloisonnement | `collect_activity` et les trois `propose_*` dans le banc commun (`PROBES`, `NOMINAL_INPUT`). Les deux outils `delegated` : `DELEGATED_PROBES` (dont une délégation qui couvrirait à tort le board de B ou un board chiffré), jouées sous délégation par un test d'Écho ; aucune écriture tentée par une sonde | `evals/isolation/probes.ts`, `agents/echo/test/deposit-isolation.test.ts` |

## Tests

Écho (`agents/echo/test/`, 14 fichiers) : **347 réussis, 15 sautés**. Evals sans modèle 74, `schedule` 43, `collect_activity` 52, vérificateur 35, propositions 28, agent 24, dépôt V3 19, cloisonnement des dépôts 16 (+ 15 sautés), modèles 17, `runEcho` 14, relecture `reviewAnswer` 9, montage des evals avec modèle 6, règle d'échec 5, programmé de bout en bout 5. Les 15 sautés sont la cible « recette Orqea » du cloisonnement des dépôts, sans variables `POD_ISOLATION_*`.

Racine (`npm test`) : 31 fichiers, **649 réussis, 102 sautés, 0 échec**. Les 102 sautés sont tous la cible « recette Orqea » : 87 dans `evals/isolation/isolation.test.ts` (63 du socle, 8 de `collect_activity`, 16 des `propose_*`) et 15 dans `agents/echo/test/deposit-isolation.test.ts`. S'ajoutent, dans le banc commun, 24 tests réussis sur la cible faux serveur pour les outils d'Écho (8 de `collect_activity`, 16 des `propose_*`) et leurs contrôles de schéma.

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

Rien du socle n'est réécrit ; chaque manque est contourné dans Écho, au plus près, et marqué.

**Socle (thread Kéa)**

1. **Exécuteur différé (`DeferredRunner`).** La route `POST /agents/:agentId/runs` répond 501. V3 est prêt côté Écho : `runScheduledReport` avec `generate = generateScheduledReport(...)` et `deposit = depositThroughTools(echoDepositToolset(...))` (testé de bout en bout, `agents/echo/test/scheduled.test.ts`). L'exécuteur doit fournir : la délégation et le contexte délégué obtenus d'Orqea (`loadDelegation`), le stockage des clés d'unicité (Redis `SET NX PX`), `checkBoardAccess` (`probeBoardAccess`), le modèle résolu, `stopSchedule` ; il appelle `runScheduledReport` plutôt que `runAgent`, puisque le dépôt suit la vérification. Écho ajoutera alors `"schedule"` à ses déclencheurs.
2. **Banc de cloisonnement des outils `delegated`.** `evals/isolation/isolation.test.ts` appelle chaque outil en `chat`, où un outil `delegated` est toujours refusé : `deposit_report_card` et `notify_author` ne peuvent donc pas entrer dans `createDefaultRegistry` sans casser la CI. Ils sont exportés par `@pod/tools` (`REPORT_DEPOSIT_TOOLS`) et Écho les enregistre lui-même (`echoDepositRegistry`). Besoin : jouer les sondes d'un outil `delegated` sous délégation (forme proposée : `DelegatedProbe.delegatedBoards` et `DELEGATED_NOMINAL_INPUT`, déjà dans `probes.ts`, jouées par `agents/echo/test/deposit-isolation.test.ts`). Ensuite : une ligne dans `createDefaultRegistry`, et ce test d'Écho disparaît.
3. **Relecture des propositions en conversation.** `reviewAnswer` ne reçoit pas les propositions émises : en conversation, le texte exact d'une proposition n'est pas passé au vérificateur de chiffres et de sources (seul `runEcho` le fait). Palliatifs dans Écho : la proposition est refusée si son texte porte un lien hors d'Orqea ou une image ; l'utilisateur voit le texte exact avant de confirmer ; l'avertissement de la réponse vaut pour le texte proposé quand c'est le même. Besoin : les propositions dans `AnswerToReview`, ou un crochet qui ajoute un avertissement à la carte « Confirmer / Annuler ».
4. **`get_task` sous délégation.** Le registre ne compare que `input.boardId` à la délégation : `get_task` (outil partagé, par `taskId`) ne vérifie pas que la carte est sur un board délégué. Sans effet sur Écho (le modèle ne voit que `collect_activity` en programmé), à traiter dans l'outil du socle.

**Cahier / produit**

5. **Identifiants des destinataires.** `propose_email_members` désigne les membres par id ; le modèle ne les connaît que par le cadre ou par `actors` de `collect_activity` (aucun outil de lecture ne liste les membres d'un board, le cahier n'en prévoit pas). Sinon, le prompt lui fait demander à l'utilisateur de choisir les destinataires dans l'interface. À trancher : un sélecteur de destinataires dans le panneau, ou un outil `list_board_members`.

**Orqea** : les routes marquées « à créer » ci-dessous.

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
| Rattrapage d'un rapport programmé | Seule la dernière échéance manquée est rattrapée, une fois ; réservation de la clé 30 min, puis rattrapable si l'exécution a été interrompue ; la clé est aussi transmise à Orqea, qui ne dépose pas deux fois |
| Courriel à une adresse externe | Non (recommandation du cahier) : seulement des membres du board, par id, au plus 50 |
| Archive des rapports | Pas d'archive propre au Pod : le texte déposé dans la carte, ou la notification, fait foi |
