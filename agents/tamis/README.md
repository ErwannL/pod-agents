# Tamis

L'agent de tri du Pod d'Orqea : sur chaque carte qui arrive dans une liste surveillée (formulaire, Poche, signalement de bug, Vigie, extension, MCP), il propose ou applique des étiquettes, une priorité, une liste, et repère les doublons, sans jamais sortir du board ni de la délégation.

- Cahier : [`docs/agents/tamis.md`](../../docs/agents/tamis.md)
- Décisions et rebranchement sur le socle : [`DECISIONS.md`](DECISIONS.md)
- Ce qu'Orqea doit fournir : [`ORQEA_CONTRAT.md`](ORQEA_CONTRAT.md)

## Contenu

| Chemin | Rôle |
| --- | --- |
| `agent.ts`, `prompt.md` | Déclaration du socle (`defineAgent` : modèle `auto`, `claude-haiku-5-5` recommandé, 3 itérations) et prompt système |
| `src/` | Pipeline de tri, déclencheurs, lot horaire, résumé, annulation, routes de l'interface ; `socle.ts` ne garde que ce qui manque encore au socle, `registre.ts` ajoute `apply_triage` au registre par défaut |
| `../../packages/tools/src/tamis/` | Outils au format du socle (`propose_triage`, `apply_triage`, `propose_merge`, `propose_move_board`), schémas en liste fermée, propositions, lectures du pipeline |
| `test/` | Tests sans modèle : pipeline, routes, lot horaire, sécurité, outils (`outils/`), evals sans modèle (`evals/`) ; Orqea simulé, monde de démo et faux modèles dans `test/simulation/` |
| `../../packages/tools/test/tamis/` | Tests des propositions, du vocabulaire et du texte |
| `../../evals/tamis/` | 200 entrées de démo, 30 cartes piégées, banc d'eval, lanceur `executer.ts` et `tamis.eval.ts` |

## Commandes

À la racine du dépôt (Node ≥ 22.18, npm ; Tamis fait partie du workspace `@pod/agents`) :

```sh
npm install
npm run check                  # lint, typecheck et tous les tests, Tamis compris
npx vitest run --project unit agents/tamis packages/tools/test/tamis   # les tests de Tamis seuls
npm run test:isolation         # cloisonnement du socle (sondes des outils de Tamis comprises)
npm run eval:tamis             # eval avec un vrai modèle ; ignorée (code 0) sans ANTHROPIC_API_KEY
```

Pour l'eval avec modèle : `ANTHROPIC_API_KEY=… npm run eval:tamis`, ou `ant auth login` puis `TAMIS_EVAL_FORCER=1 npm run eval:tamis`. Options par variables : `TAMIS_EVAL_LIMITE=N`, `TAMIS_EVAL_REJEUX=N`, `TAMIS_EVAL_SEULEMENT=exactitude|injection`, `TAMIS_EVAL_JSON=rapport.json`, `TAMIS_EVAL_MODELE`, `TAMIS_EVAL_EFFORT`, `TAMIS_EVAL_REPLIS=0` ; ou directement `node evals/tamis/executer.ts --limite N --rejeux N --seulement exactitude --json rapport.json`. Un passage complet fait au moins 500 appels au modèle (200 entrées et 30 pièges × 10 rejeux).

## État

V1, V2 et V3 sont construites et rebranchées sur le socle, testées contre l'Orqea simulé derrière le vrai client Orqea du socle. Restent : ce qui manque au socle (`DECISIONS.md`, « Rebranchement sur le socle »), les points d'Orqea à confirmer (`ORQEA_CONTRAT.md`) et la mesure avec un vrai modèle (`npm run eval:tamis`).
