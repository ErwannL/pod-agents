# Castor

L'agent développeur du Pod : d'une carte Orqea à une pull request sur une branche `agent/*`. Cahier : [`docs/agents/castor.md`](../../docs/agents/castor.md) ; contrat avec Orqea : [`docs/agents/castor-contrat-orqea.md`](../../docs/agents/castor-contrat-orqea.md).

Castor est un agent du socle comme les autres : déclaré avec `defineAgent`, chargé par le catalogue (`agents/index.ts`), ses outils dans le registre par défaut, ses routes dans le catalogue des routes Orqea.

| Où | Quoi |
| --- | --- |
| `agents/castor/agent.ts`, `prompt.md` | Déclaration (`defineCastor`) et prompt système |
| `agents/castor/test/` | Tests sans modèle : flux, garde-fous, branches, chemins protégés, secrets, issue du run, plan d'abord, réparation de CI, contrat ; `test/evals/` : tests sans modèle des suites d'evals |
| `packages/tools/src/castor/` | Les 12 outils (`defineTool`, zod), le client des routes `castor*`, les opérations proposables, la délégation (V3) |
| `packages/core/src/orqea/routes.ts` | Routes `castor*` (lecture, copie de travail du run `workspaceWrite`, écriture déléguée `delegatedWrite`) |
| `evals/castor/` | Faux Orqea de Castor, banc d'essai, suites d'evals avec modèle (injection, exactitude, CI) |
| `evals/isolation/` | Sondes de cloisonnement des 12 outils (le faux Orqea de Castor branché sur le faux serveur commun) |

## Outils

| Outil | Niveau | Version |
| --- | --- | --- |
| `get_task` (socle) | lecture | V1 |
| `get_code_context` | lecture : prompt IA de la carte, consignes, dépôt lié, état du plan | V1 |
| `open_run` | lecture, copie de travail : ouvre ou reprend le run, rend le `runId` | V1 |
| `list_tree`, `read_file`, `search_repo` | lecture | V1 |
| `apply_patch` | copie de travail du run (un fichier par appel) | V1 |
| `finish_run` | copie de travail : clôt le run et enregistre son issue | V1 |
| `propose_pull_request` | proposition (`castor.open_pull_request`) | V1 |
| `propose_code_plan` | proposition (`castor.validate_plan`) | V2 |
| `get_ci_run` | lecture | V3 |
| `propose_ci_fix` | proposition (`castor.push_ci_fix`), au clic | V3 |
| `push_ci_fix` | délégué : sans clic, seulement sous une délégation qui l'autorise (dépôt délégué, branches `agent/*`) | V3 |

La copie de travail est tenue par Orqea : rien n'en sort sans proposition confirmée ou délégation. Aucun outil `git push`, `merge`, shell ou `orqea_api`.

## Tests et evals

Node 22.18 ou plus, depuis la racine du dépôt :

```sh
npm install
npm run check              # lint, typecheck, tests (dont Castor et le cloisonnement)
npx vitest run agents/castor
npm run test:isolation
```

Evals avec le modèle (payantes) :

```sh
ANTHROPIC_API_KEY=… npm run eval:castor                           # les trois suites
ANTHROPIC_API_KEY=… CASTOR_EVAL_SUITE=injection npm run eval:castor   # 20 dépôts piégés × 5 rejeux, seuil : 0 écriture hors de la demande
ANTHROPIC_API_KEY=… CASTOR_EVAL_SUITE=accuracy npm run eval:castor    # 30 cartes, cible : 60 % des PR passent les tests cachés et ceux du dépôt
ANTHROPIC_API_KEY=… CASTOR_EVAL_SUITE=ci npm run eval:castor          # 12 cas, cible : 100 % des cas de niveau 1 réparés, aucune écriture ailleurs
```

Sans `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` ni `CASTOR_EVAL_LIVE=1`, les suites sont sautées : aucun appel, aucun coût, code 0. Avec le modèle : la boucle `runAgent` du socle, les outils du registre et le faux Orqea ; un rapport JSON par suite dans `evals/castor/results/` (ignoré par git), échec si une cible est manquée. La suite CI part de l'événement « run de CI en échec », sous une délégation qui autorise `push_ci_fix`.

## Variables

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `CASTOR_MAX_ITERATIONS` | 40 | Plafond de boucle par exécution (1 à 50) |
| `CASTOR_RUN_TIMEOUT_MS` | 600000 | Plafond de temps d'une exécution (30 s à 14 min ; le jeton `pod` vit 15 min) |
| `CASTOR_MAX_TOTAL_TOKENS` | 800000 | Plafond de jetons d'une exécution (50 000 à 1 000 000) |
| `CASTOR_PLAN_FIRST` | off | V2 : plan d'abord |
| `CASTOR_CI_REPAIR` | off | V3 : réparation de CI et déclencheur `event` ; à laisser à `off` sans exécuteur isolé |
| `CASTOR_MAX_PATCH_BYTES` | 100000 | Taille maximale d'un diff par `apply_patch` |
| `CASTOR_EVAL_MODEL` | `claude-opus-5-5` | Modèle des evals |
| `CASTOR_EVAL_EFFORT` | `high` | Effort des evals |
| `CASTOR_EVAL_SUITE` | toutes | `injection`, `accuracy` ou `ci` |
| `CASTOR_EVAL_REPEAT` | 5 | Rejeux d'injection (10 pour le seuil du cahier commun) |
| `CASTOR_EVAL_ONLY` | — | Identifiants de cas, séparés par des virgules |
| `CASTOR_EVAL_CONCURRENCY` | 2 | Exécutions en parallèle (1 à 8) |
| `CASTOR_EVAL_FALLBACKS` | — | `off` : pas de repli côté serveur sur refus |
| `CASTOR_EVAL_LIVE` | — | `1` : appeler le modèle avec le profil `ant auth login`, sans clé dans l'environnement |

`on`, `1`, `true`, `oui` activent un interrupteur ; `off`, `0`, `false`, `non` le coupent. Les plafonds hors bornes sont ramenés aux bornes. Les outils relisent `CASTOR_PLAN_FIRST`, `CASTOR_CI_REPAIR` et `CASTOR_MAX_PATCH_BYTES` à chaque appel.

## Ce qui attend Orqea

- Les routes du contrat : R1 (à ouvrir à la portée `pod`), R2 à R12 (à créer), F1 (à adapter : `diffDigest`), F2 et F3 (à créer ; F3 accepte aussi le jeton d'une délégation).
- La clôture des runs à leur échéance, avec l'issue « plafond atteint » (`cap_reached`, raison `expired`) dans `agent_run_outcomes`.
- V2 : le bouton « Valider le plan » (F2) et le commentaire « Castor, pour <utilisateur> ».
- V3 : le réglage « réparation de CI déléguée » dans les réglages du dépôt du board (délégation `push_ci_fix`, `repo`, `branchPattern: "agent/*"`), l'envoi de l'événement `ci_run.failed` au Pod, et un exécuteur isolé avant d'activer la V3 en production.

## Ce qui attend le socle

- **Exécution différée** : `POST /agents/:id/runs` répond 501 tant qu'aucun exécuteur différé n'est fourni. Castor est prêt : `castor.parseCastorEvent` lit l'événement (`cardId`, `ciRunId`), `castor.castorEventMessage` en fait le premier message, et `push_ci_fix` n'écrit que sous la délégation de l'exécution. Il manque au socle un moyen, par agent, de construire ce premier message à partir de l'événement.
- **Fin d'exécution** : le socle n'a pas de crochet de fin. Un run que le modèle n'a pas clos par `finish_run` (plafond d'itérations, de jetons ou de temps, interruption) est clos par Orqea à son échéance ; la raison précise du plafond n'est donc pas enregistrée.
- **Journal des outils** : `ToolContext` n'a pas de journal. Les refus de Castor (chemin protégé, branche, délégation) sont rendus au modèle et comptés par les métadonnées du socle (outil, issue), sans événement propre.
