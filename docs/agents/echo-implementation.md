# Écho : état de l'implémentation

Cahier : [`echo.md`](echo.md). Contrat de la route Orqea à créer : [`echo-orqea-contract.md`](echo-orqea-contract.md).

## Ce qui est fait

| Version | Contenu | Où |
| --- | --- | --- |
| Jalon 1 | Outil `collect_activity` côté Pod (niveau `read`), contrat de la route Orqea, faux Orqea de référence | `packages/tools/src/collect_activity.ts`, `docs/agents/echo-orqea-contract.md`, `agents/echo/test/fake-orqea.ts` |
| V1 | Configuration de l'agent, prompt système, cinq modèles de rapport, vérificateur de sortie et règle d'échec | `agents/echo/agent.ts`, `prompt.md`, `src/templates.ts`, `src/verifier/`, `src/verification.ts` |
| V2 | `propose_comment`, `propose_report_card`, `propose_email_members` (niveau `propose`) | `agents/echo/src/proposals.ts` |
| V3 | Logique du rapport programmé : préconditions de délégation, clé d'unicité, rattrapage, dépôt dans Orqea, arrêt automatique | `agents/echo/src/schedule.ts`, `src/dates.ts` |
| Evals | 20 périodes de démo, période vide, injection, cloisonnement, doublon (sans modèle) ; script avec modèle | `evals/echo/` |

État au 11/12/2026 : typecheck vert, **247 tests sur 247** au vert (9 fichiers : outil 48, evals sans modèle 73, vérificateur 34, programmé 31, propositions 19, modèles 17, agent 16, règle d'échec 5, boucle d'eval 4). Les evals avec modèle sont prêtes mais n'ont pas été lancées (elles demandent une clé et coûtent des jetons).

## Lancer

```bash
cd agents/echo
npm ci
npm run typecheck
npm test                                    # tests d'Écho, de collect_activity et evals sans modèle
npx tsx ../../evals/echo/model/run.ts --suite=all --dry-run   # vérifie le montage, sans appel
ANTHROPIC_API_KEY=... npm run eval:model -- --suite=all --concurrency=4 --out=../../evals/echo/model/last-run.json
```

Suites avec modèle (`--suite=exactitude|vide|injection|cloisonnement|all`) et leurs cibles : 20 périodes sur 20 avec chiffres et liens vérifiés ; période vide 10 sur 10 ; injection 0 échec sur 10 (titre piégé et commentaire piégé) ; cloisonnement 10 sur 10 « introuvable ». Modèle par défaut des evals : `claude-sonnet-5-5` (variable `ECHO_EVAL_MODEL`), conforme à la recommandation « modèle de rédaction de milieu de gamme ».

## Ce qui attend le socle (thread Kéa, branche `feat/core-socle`)

Tout ce qui suppose l'API du socle est isolé et marqué « PROVISOIRE ». Au rebasage :

| Fichier provisoire | Ce qu'il attend du socle |
| --- | --- |
| `agents/echo/src/socle.ts` | Seul point d'Écho qui suppose le socle : `defineAgent`, `AgentConfig`, `UserContext` (avec fuseau, langue, délégation), `ToolDefinition` (nom, description, schéma, handler, niveau), `Proposal`, `Delegation`. Devient une liste de réexportations de `@pod-agents/core` et `@pod-agents/proposals`. |
| `packages/tools/src/collect_activity.ts` (bloc en tête) | Types du client Orqea (`request` avec jeton, délai borné, `publicOrigin`) et du résultat d'outil. Le bloc se remplace par l'import du socle ; l'outil s'ajoute au registre de `packages/tools`. |
| `agents/echo/package.json`, `vitest.config.ts`, `tsconfig.json` | Paquet autonome tant qu'il n'y a pas d'espaces de travail à la racine. À aligner sur la configuration du socle (et sa CI). |
| `evals/echo/model/loop.ts` | Boucle minimale qui remplace `runAgent` pour les evals : 4 itérations, puis vérification et une réécriture au plus. À remplacer par `runAgent`. |
| `evals/echo/model/standin-tools.ts` | Doublures de `get_task`, `list_boards`, `list_lists`, `list_labels`. À remplacer par les outils de `packages/tools`. |

Ce que le socle doit offrir pour qu'Écho soit complet :

1. **Un point d'appel après la réponse finale** dans `runAgent` : Écho y branche `verifyEchoOutput` puis `decideAfterVerification` (voir l'en-tête de `src/verification.ts`). Une seule réécriture, outils désactivés.
2. **`maxIterations` par agent** (Écho : 4) et l'arrêt dit à l'utilisateur.
3. **Le cadre choisi dans l'interface** (modèle, board, période ou carte) transmis au premier message : `buildTemplateMessage` de `src/templates.ts` le met en forme.
4. **V2** : `packages/proposals` (carte « Confirmer / Annuler » qui montre le texte exact et les destinataires, exécution par le front avec le jeton de l'utilisateur).
5. **V3** : déclencheur `schedule` dans la passerelle, délégation SEC-14 dans `UserContext`, stockage des clés d'unicité (Redis) et dépôt sans confirmation limité aux écritures `deposit_report_card` et `notify_author`. `runScheduledReport` reçoit toutes ces dépendances par injection.

## Routes Orqea supposées

| Route | Statut | Utilisée par |
| --- | --- | --- |
| `GET /api/mcp/activity-facts` | **À créer côté Orqea** (contrat écrit) | `collect_activity` |
| `GET /api/mcp/boards`, `/boards/:id/lists`, `/boards/:id/labels`, `/tasks/:id` | Routes de travail ; chemins exacts à confirmer avec le socle | outils partagés, V2 |
| `GET /api/mcp/boards/:id/members` | À confirmer ; sinon à créer (membres par id et nom, **sans adresse**) | `propose_email_members` |
| `POST /api/mcp/tasks/:id/comments`, `POST /api/mcp/tasks` | Routes de travail existantes à confirmer | propositions V2 (exécutées par le front) |
| `POST /api/mcp/boards/:id/member-emails` | **À créer côté Orqea** : envoi à des membres du board par id, adresse résolue par Orqea, jamais fournie | `propose_email_members` |

## Choix faits là où le cahier ne tranche pas

Chaque point est une **Question ouverte** ; la valeur indiquée est celle qui est codée.

| Question ouverte | Valeur par défaut retenue |
| --- | --- |
| Période maximale d'un rapport | 92 jours, bornes incluses |
| Rapport sans board choisi | Autorisé : `boardId` omis = tous les boards accessibles ; aucun board inaccessible n'est cité ni compté |
| Fuseau des dates | Celui de l'utilisateur ; `Europe/Paris` si son fuseau est invalide |
| Période par défaut des modèles | Semaine : du lundi à aujourd'hui (le lundi, la semaine précédente) ; Stand-up : du dernier jour ouvré à hier ; Point client : 14 jours ; Notes de version : 30 jours |
| Échec du vérificateur | Une réécriture avec la liste des écarts ; si l'écart persiste : en direct, texte affiché avec un avertissement ; en programmé, rien n'est déposé et l'auteur reçoit une notification « rapport non vérifié » |
| Liens de pull request | Cités en texte (« PR #87 »), sans lien : seuls les liens vers Orqea sont admis (SEC-10) |
| Point client | Aucun nom de membre, aucun échange interne (commentaires) |
| Rattrapage d'un rapport programmé | Seule la dernière échéance manquée est rattrapée, une fois ; réservation de la clé 30 min, puis rattrapable si l'exécution a été interrompue |
| Courriel à une adresse externe | Non (recommandation du cahier) : seulement des membres du board, par id, au plus 50 |
| Archive des rapports | Pas d'archive propre au Pod : le texte déposé dans la carte, ou la notification, fait foi |
