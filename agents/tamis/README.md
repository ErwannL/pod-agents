# Tamis

L'agent de tri du Pod d'Orqea : sur chaque carte qui arrive dans une liste surveillée (formulaire, Poche, signalement de bug, Vigie, extension, MCP), il propose ou applique des étiquettes, une priorité, une liste, et repère les doublons, sans jamais sortir du board ni de la délégation.

- Cahier : [`docs/agents/tamis.md`](../../docs/agents/tamis.md)
- Décisions, rebranchement sur le socle et sur l'exécuteur différé : [`DECISIONS.md`](DECISIONS.md)
- Ce qu'Orqea doit fournir : [`ORQEA_CONTRAT.md`](ORQEA_CONTRAT.md)

## Contenu

| Chemin | Rôle |
| --- | --- |
| `agent.ts`, `prompt.md` | Déclaration du socle (`defineAgent` : modèle `auto`, `claude-haiku-5-5` recommandé, 3 itérations, déclencheurs `event` et `schedule` avec `runDeferred`, plafonds de l'exécution) et prompt système |
| `src/` | Pipeline de tri, déclencheurs, lot horaire, résumé, annulation, routes de l'interface ; `differe.ts` branche Tamis sur l'exécuteur différé de la passerelle, `socle.ts` ne garde que ce qui manque encore au socle |
| `../../packages/tools/src/tamis/` | Outils au format du socle (`propose_triage`, `apply_triage`, `propose_merge`, `propose_move_board`), schémas en liste fermée, propositions, lectures du pipeline |
| `test/` | Tests sans modèle : bout en bout par la passerelle (`bout-en-bout.test.ts`), branchement différé, pipeline, routes, lot horaire, sécurité, outils (`outils/`), evals sans modèle (`evals/`) ; Orqea simulé (routes de travail, de service, d'identité et de quota), monde de démo et faux modèles dans `test/simulation/` |
| `../../packages/tools/test/tamis/` | Tests des propositions, du vocabulaire et du texte |
| `../../evals/tamis/` | 200 entrées de démo, 30 cartes piégées, banc d'eval, lanceur `executer.ts` et `tamis.eval.ts` |

## Commandes

À la racine du dépôt (Node ≥ 22.18, npm ; Tamis fait partie du workspace `@pod/agents`) :

```sh
npm install
npm run check                  # lint, typecheck et tous les tests, Tamis compris
npx vitest run --project unit agents/tamis packages/tools/test/tamis   # les tests de Tamis seuls
npm run test:isolation         # cloisonnement du socle (sondes des outils de Tamis comprises, apply_triage sous délégation)
npm run eval:tamis             # eval avec un vrai modèle ; ignorée (code 0) sans ANTHROPIC_API_KEY
```

Pour l'eval avec modèle : `ANTHROPIC_API_KEY=… npm run eval:tamis`, ou `ant auth login` puis `TAMIS_EVAL_FORCER=1 npm run eval:tamis`. Options par variables : `TAMIS_EVAL_LIMITE=N`, `TAMIS_EVAL_REJEUX=N`, `TAMIS_EVAL_SEULEMENT=exactitude|injection`, `TAMIS_EVAL_JSON=rapport.json`, `TAMIS_EVAL_MODELE`, `TAMIS_EVAL_EFFORT`, `TAMIS_EVAL_REPLIS=0` ; ou directement `node evals/tamis/executer.ts --limite N --rejeux N --seulement exactitude --json rapport.json`. Un passage complet fait au moins 500 appels au modèle (200 entrées et 30 pièges × 10 rejeux).

## État

V1, V2 et V3 sont construites et rebranchées sur le socle. Un tri passe de bout en bout par `POST /agents/tamis/runs` : la passerelle et son exécuteur différé appellent `runDeferred`, avec le lecteur et les outils sous délégation, le modèle compté et le magasin de clés partagé ; le lot horaire arrive par le même point (`trigger: "schedule"`). Testé contre l'Orqea simulé derrière le vrai client Orqea du socle.

Restent : ce qui manque au socle (`DECISIONS.md`, « Reste dans l'adaptateur » : stockage persistant et notifieur injectés dans `runDeferred`, routes de l'agent, effacement et purge, `createdAt` de la délégation, motif d'arrêt typé) ; en production, sans stockage branché (`brancherServicesDifferes`), une exécution échoue (`stockage_absent`) plutôt que de perdre des tris. Puis les points d'Orqea à confirmer (`ORQEA_CONTRAT.md` : clés d'unicité, programme horaire, routes de service, réglages de la délégation) et la mesure avec un vrai modèle (`npm run eval:tamis`).
