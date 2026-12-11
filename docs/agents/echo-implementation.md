# Écho : état de l'implémentation

Cahier : [`echo.md`](echo.md). Contrat de la route Orqea à créer : [`echo-orqea-contract.md`](echo-orqea-contract.md).

État au 11/12/2026 : Écho est branché sur le socle commun (`feat/core-socle`, commit `0e3543b`). Il vit dans l'espace de travail `@pod/agents` (plus de paquet autonome), ses outils sont dans le registre de `@pod/tools`, ses tests tournent avec la configuration vitest racine. Lint, typecheck et `npm test` au vert.

## Ce qui est branché sur le socle

| Version | Contenu | Où |
| --- | --- | --- |
| Jalon 1 | `collect_activity` (niveau `read`) écrit avec `defineTool` (schéma zod strict, sans id d'utilisateur, de propriétaire ni jeton), dans `createDefaultRegistry` ; appel par le client du socle (clé de catalogue `activityFacts`), liens construits par la `LinkPolicy` ; validation de la période, relecture en liste blanche, plafond de 300 faits, avertissements de pied, SEC-05, SEC-13 | `packages/tools/src/collect_activity.ts`, `packages/core/src/orqea/routes.ts`, `evals/support/activityFacts.ts` (implémentation de référence) |
| V1 | Agent déclaré avec `defineAgent` : outils du registre `collect_activity`, `get_task`, `list_boards`, `list_lists`, `list_labels` ; `maxIterations: 4` (tours de modèle, réponse comprise) ; `resultLimits` 300 éléments / 128 Ko (sinon le socle couperait les faits à 50) ; budget de 250 000 jetons. Prompt, cinq modèles de rapport, vérificateur de sortie et règle d'échec inchangés | `agents/echo/agent.ts`, `prompt.md`, `src/templates.ts`, `src/verifier/`, `src/verification.ts` |
| Vérificateur | **En conversation** : crochet `reviewAnswer` du socle (`agent.ts` → `src/review.ts`) : après la réponse finale, `verifyEchoOutput` puis `decideAfterVerification` ; un écart ajoute l'avertissement à la fin de la réponse et ses codes sont journalisés (événement `review`). Pas de réécriture : le texte est déjà diffusé. **Programmé et evals** : `runEcho` (`src/run.ts`) autour de `runAgent` : vérifie la réponse et chaque proposition, et fait au plus une réécriture sans outil | `agents/echo/src/review.ts`, `agents/echo/src/run.ts` |
| V2 | `propose_comment`, `propose_report_card`, `propose_email_members` (niveau `propose`) au format `@pod/proposals` (opérations `comment.create`, `card.create`, `board.email_members`) : lecture de contrôle de la cible, `not_found` hors droits, refus d'un board chiffré, destinataires par id de membre (jamais une adresse), corps borné à 20 Ko. Vérification du texte proposé dans `runEcho` (avertissement pour la carte « Confirmer / Annuler ») | `packages/tools/src/propose_publication.ts`, `agents/echo/src/tools.ts` |
| V3 | Rapport programmé sur la forme réelle de la délégation (`Delegation` du socle, `ctx.delegation` ; l'écriture de dépôt dans `writesWithoutConfirmation` **et** dans `tools`, comme le niveau `delegated` l'exige) : préconditions SEC-14, relecture du board avec le jeton délégué (`probeBoardAccess`, seulement si le board est délégué), clé d'unicité, rattrapage, dépôt dans Orqea, arrêt automatique. Sous délégation, `runEcho` refuse une collecte sans board | `agents/echo/src/schedule.ts`, `src/run.ts` |
| Evals | Sans modèle : 20 périodes de démo, période vide, injection, cloisonnement, doublon de déclenchement, par le registre et le faux Orqea. Avec modèle : vraie boucle (`runEcho` → `runAgent`), outils du registre, modèle Anthropic du socle ; montage testé avec un modèle scripté | `agents/echo/test/evals.test.ts`, `evals/echo/`, `agents/echo/test/model-evals.test.ts` |
| Cloisonnement | `collect_activity` dans `evals/isolation` (5 sondes, entrée nominale, jeton révoqué, autre portée). Les trois `propose_*` : sondes `PROPOSAL_PROBES` jouées par un test d'Écho sur le même monde | `evals/isolation/probes.ts`, `agents/echo/test/isolation.test.ts` |

Tests d'Écho : **308 réussis, 16 sautés** (12 fichiers dans `agents/echo/test/` : evals sans modèle 73, `collect_activity` 52, programmé 42, vérificateur 35, propositions 23, agent 18, modèles 17, cloisonnement des propositions 17 + 16 sautés, `runEcho` 12, relecture `reviewAnswer` 8, montage des evals avec modèle 6, règle d'échec 5). Les 16 sautés sont la cible « recette Orqea » du cloisonnement, sans variables `POD_ISOLATION_*`. S'y ajoutent les 8 tests de cloisonnement de `collect_activity` dans `evals/isolation/isolation.test.ts` (+ 8 sautés en recette) et ses contrôles de schéma.

Racine (`npm test`) : 29 fichiers, 579 réussis, 87 sautés, 0 échec (socle seul : 259 réussis, 63 sautés). Les 87 sautés sont tous la cible « recette Orqea » : 63 du socle, 8 de `collect_activity`, 16 des propositions.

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

## Ce qui attend le socle (thread Kéa)

Rien du socle n'est réécrit ; chaque manque est contourné dans Écho, au plus près, et marqué.

1. **Réécriture en conversation.** Le crochet `reviewAnswer` est branché (`src/review.ts`) mais ne peut qu'ajouter un avertissement : la réponse est diffusée au fil de l'eau. La réécriture unique que demande le cahier n'a donc lieu que dans `runEcho` (programmé, evals). Besoin : pouvoir retenir la réponse d'un agent jusqu'à sa relecture, ou un tour de réécriture sans outil dans la même session. Le crochet ne donne pas non plus le message de l'utilisateur (les nombres de la demande ne sont pas admis d'office) ni l'origine publique (lue dans les liens calculés par le Pod).
2. **`agentId` dans `ToolContext`.** Le registre exige `proposal.agentId === ctx.agentId`, mais le handler ne connaît pas l'agent. Les `propose_*` sont donc construits par agent (`publicationProposalTools(agentId)`), hors de `createDefaultRegistry`, et l'agent ne les déclare pas encore (la passerelle charge Écho avec le registre par défaut) : **V2 n'est pas exposé en conversation**. Besoin : `agentId` dans `ToolContext` (ou le registre qui remplit `proposal.agentId`). Ensuite : une ligne dans `createDefaultRegistry`, fusion de `PROPOSAL_PROBES` dans `PROBES`, suppression de `agents/echo/test/isolation.test.ts`, ajout des `propose_*` à `agent.ts`.
3. **Déclencheur et délégation dans `ToolContext`.** Le registre ne contrôle que `input.boardId` contre `delegation.boardIds`. Une collecte sans `boardId` (tous les boards) sous délégation est refusée par `runEcho` (`tracedToolset`), pas par le registre. Le refus d'une proposition hors conversation repose sur `delegation.tools`.
4. **Exécuteur différé (`DeferredRunner`).** La route `POST /agents/:agentId/runs` est posée (corps typé), mais la passerelle n'a que l'interface de l'exécuteur (501 sans implémentation) ; `gateway/src/runs.ts` gère les flux, pas les exécutions différées. V3 n'est donc pas branché : `runScheduledReport` attend par injection `loadDelegation` (délégation et contexte construits par la passerelle), `checkBoardAccess` (`probeBoardAccess`), `generate` (`runEcho` sous déclencheur `schedule`), `deposit`, `stopSchedule` et le stockage des clés d'unicité (Redis `SET NX PX`).
5. **Écritures sans confirmation.** Le socle a le niveau `delegated` (`tc.writer`, routes `delegatedWrite`), mais aucune route n'est encore marquée `delegatedWrite`. Le dépôt deviendra deux outils `delegated`, `deposit_report_card` et `notify_author` (noms déjà exigés par `checkPreconditions`), avec leurs routes Orqea, quand l'exécuteur différé existera.

## Routes Orqea

Toutes les lectures passent par le catalogue du socle (`packages/core/src/orqea/routes.ts`).

| Route | Clé de catalogue | Statut | Utilisée par |
| --- | --- | --- | --- |
| `GET /api/mcp/activity-facts` | `activityFacts` | **À créer dans Orqea** (contrat écrit, implémentation de référence) | `collect_activity` |
| `GET /api/mcp/boards`, `/boards/:id/lists`, `/boards/:id/labels`, `/tasks/:id` | `listBoards`, `listLists`, `listLabels`, `getTask` | Routes du socle | outils partagés, contrôles des `propose_*`, `probeBoardAccess` |
| `GET /api/mcp/boards/:id/members` | `listBoardMembers` | **À créer dans Orqea** : membres par id et nom, **sans adresse** | `propose_email_members` |
| `POST /api/mcp/tasks/:id/comments`, `POST /api/mcp/tasks` | (propositions) | Routes de travail à confirmer | `propose_comment`, `propose_report_card` (exécutées par le front) |
| `POST /api/mcp/boards/:id/member-emails` | (proposition) | **À créer dans Orqea** : envoi à des membres par id, adresse résolue par Orqea | `propose_email_members` (exécutée par le front) |
| dépôt programmé (carte, notification à l'auteur) | — | **À définir** : routes `delegatedWrite` (point 5) | V3 |

## Choix faits là où le cahier ne tranche pas

Chaque point est une **Question ouverte** ; la valeur indiquée est celle qui est codée.

| Question ouverte | Valeur par défaut retenue |
| --- | --- |
| Période maximale d'un rapport | 92 jours, bornes incluses |
| Rapport sans board choisi | Autorisé en conversation : `boardId` omis = tous les boards accessibles ; aucun board inaccessible n'est cité ni compté. Refusé sous délégation |
| Fuseau des dates | Celui de l'utilisateur ; `Europe/Paris` si son fuseau est invalide |
| Période par défaut des modèles | Semaine : du lundi à aujourd'hui (le lundi, la semaine précédente) ; Stand-up : du dernier jour ouvré à hier ; Point client : 14 jours ; Notes de version : 30 jours |
| Échec du vérificateur | Une réécriture avec la liste des écarts ; si l'écart persiste : en direct, texte affiché avec un avertissement ; en programmé, rien n'est déposé et l'auteur reçoit une notification « rapport non vérifié ». Une exécution arrêtée par le socle (tours, budget, refus) n'est pas vérifiée ; en programmé, rien n'est déposé |
| Liens de pull request | Cités en texte (« PR #87 »), sans lien : seuls les liens vers Orqea sont admis (SEC-10) |
| Point client | Aucun nom de membre, aucun échange interne (commentaires) |
| Rattrapage d'un rapport programmé | Seule la dernière échéance manquée est rattrapée, une fois ; réservation de la clé 30 min, puis rattrapable si l'exécution a été interrompue |
| Courriel à une adresse externe | Non (recommandation du cahier) : seulement des membres du board, par id, au plus 50 |
| Archive des rapports | Pas d'archive propre au Pod : le texte déposé dans la carte, ou la notification, fait foi |
