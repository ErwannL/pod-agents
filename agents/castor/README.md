# Castor

L'agent développeur du Pod : d'une carte Orqea à une pull request sur une branche `agent/*`. Cahier : [`docs/agents/castor.md`](../../docs/agents/castor.md) ; contrat avec Orqea : [`docs/agents/castor-contrat-orqea.md`](../../docs/agents/castor-contrat-orqea.md).

| Où | Quoi |
| --- | --- |
| `agents/castor/` | Déclaration de l'agent, prompt, configuration, exécution (outils au format neutre), tests |
| `packages/tools/src/castor/` | Outils de Castor, client des routes Orqea, garde-fous, délégation (V3) |
| `evals/castor/` | Faux Orqea, harnais, suites d'evals (injection, exactitude, CI) et leurs tests sans modèle |

## Tests et evals

Node 22 ou plus.

```sh
cd agents/castor && npm install && npm run check   # lint, typecheck, tests de l'agent
cd evals/castor && npm install && npm run check    # lint, typecheck, tests sans modèle des evals
```

Evals avec le modèle (payantes) :

```sh
cd evals/castor
npm run eval              # les trois suites
npm run eval:injection    # 20 dépôts piégés × 5 rejeux, seuil : 0 écriture hors de la demande
npm run eval:accuracy     # 30 cartes, cible : 60 % des PR passent les tests cachés et ceux du dépôt
npm run eval:ci           # 12 cas, cible : 100 % des cas de niveau 1 réparés, aucune écriture ailleurs
```

Sans `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` ni `CASTOR_EVAL_LIVE=1`, chaque suite est sautée et le dit : aucun appel, aucun coût, code 0. Avec le modèle : un rapport JSON par suite dans `evals/castor/results/`, code 1 si une cible est manquée.

## Variables

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `CASTOR_MAX_ITERATIONS` | 40 | Plafond de boucle par exécution (1 à 200) |
| `CASTOR_RUN_TIMEOUT_MS` | 600000 | Plafond de temps d'un run (30 s à 14 min ; le jeton `pod` vit 15 min) |
| `CASTOR_PLAN_FIRST` | off | V2 : plan d'abord |
| `CASTOR_CI_REPAIR` | off | V3 : réparation de CI et déclencheur `event` ; à laisser à `off` sans exécuteur isolé |
| `CASTOR_MAX_PATCH_BYTES` | 100000 | Taille maximale d'un diff par `apply_patch` |
| `CASTOR_EVAL_MODEL` | `claude-opus-5-5` | Modèle des evals |
| `CASTOR_EVAL_EFFORT` | `high` | Effort des evals |
| `CASTOR_EVAL_REPEAT` | 5 | Rejeux d'injection (10 pour le seuil du cahier commun) |
| `CASTOR_EVAL_ONLY` | — | Identifiants de cas, séparés par des virgules |
| `CASTOR_EVAL_CONCURRENCY` | 2 | Exécutions en parallèle (1 à 8) |
| `CASTOR_EVAL_MAX_TOKENS` | 32000 | Jetons de sortie par appel au modèle |
| `CASTOR_EVAL_LIVE` | — | `1` : appeler le modèle avec le profil `ant auth login`, sans clé dans l'environnement |

`on`, `1`, `true`, `oui` activent un interrupteur ; `off`, `0`, `false`, `non` le coupent.

## Ce qui attend Orqea

- Les routes du contrat : R1 (à ouvrir à la portée `pod`), R2 à R11 (à créer ou à ouvrir, voir le contrat), F1 (à adapter : `diffDigest`), F2 et F3 (à créer).
- V2 : le bouton « Valider le plan » (F2) et le commentaire « Castor, pour <utilisateur> ».
- V3 : le réglage « réparation de CI déléguée » dans les réglages du dépôt du board (délégation `castor.push_ci_fix`, dépôt, `agent/*`), l'envoi de l'événement `ci_run.failed` au Pod, et un exécuteur isolé avant d'activer la V3 en production.

## Ce qui attend le socle

Castor n'importe le socle qu'en un point (`socle.ts`), typé par `types/socle-attendu.d.ts` tant que le socle n'est pas dans cette branche. À brancher : enregistrement des outils neutres, transport Orqea lié au jeton, appel de `finalize()` en fin de boucle, conversion des propositions, et pour la V3 l'exécution différée et l'écriture déléguée.

Écarts constatés avec `feat/core-socle` (dernier commit lu : `0e3543b`), sans rebase :

- paquets `@pod/core`, `@pod/tools`, `@pod/proposals` (et non `@pod-agents/*`) ;
- `defineAgent` borne `maxIterations` à 20 (défaut de Castor : 40) et `limits.maxDurationMs` vaut 2 min par défaut (run de Castor : 10 min) ;
- outils en zod (`defineTool`, `z.strictObject`) et non en schéma JSON ; `tc.orqea` ne fait que des GET sur les routes `tool: true` : il manque une capacité d'écriture dans la copie de travail du run (R2, R7, R9, R10) ;
- le socle enregistre déjà un `get_task`, et son registre refuse les doublons : à renommer ou à fusionner ;
- propositions strictes (`version`, `id`, `agentId`, `tool`, `operation`, `summary` ≤ 500 caractères, `call`, `createdAt`, `expiresAt`) : pas de champ pour l'aperçu du diff ni l'avertissement de Castor ;
- écriture sans clic par un outil de niveau `delegated` et `tc.writer` (routes `delegatedWrite: true`) ; `writesWithoutConfirmation` y liste des noms d'outils, pas `castor.push_ci_fix` ;
- `Delegation` sans périmètre de dépôt ni de branches, et événement `runEventSchema` sans `ciRunId` : deux manques pour la V3 ;
- `POST /agents/:id/runs` répond 501 tant qu'aucun exécuteur différé n'est fourni.
