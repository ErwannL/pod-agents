# Tamis

L'agent de tri du Pod d'Orqea : sur chaque carte qui arrive dans une liste surveillée (formulaire, Poche, signalement de bug, Vigie, extension, MCP), il propose ou applique des étiquettes, une priorité, une liste, et repère les doublons, sans jamais sortir du board ni de la délégation.

- Cahier : [`docs/agents/tamis.md`](../../docs/agents/tamis.md)
- Décisions et rebranchement sur le socle : [`DECISIONS.md`](DECISIONS.md)
- Ce qu'Orqea doit fournir : [`ORQEA_CONTRAT.md`](ORQEA_CONTRAT.md)

## Contenu

| Chemin | Rôle |
| --- | --- |
| `agent.ts`, `prompt.md` | Déclaration (modèle `auto`, léger recommandé, 3 itérations) et prompt système |
| `src/` | Pipeline de tri, déclencheurs, lot horaire, résumé, annulation, routes de l'interface ; `socle.ts` est le seul point de contact avec le socle |
| `../../packages/tools/src/tamis/` | Les 9 outils (lectures, `propose_triage`, `apply_triage`, `propose_merge`, `propose_move_board`), schémas en liste fermée, client des routes d'Orqea |
| `simulation/` | Orqea simulé, monde de démo, faux modèles, adaptateur de l'API Claude pour les evals |
| `test/` | Tests sans modèle du pipeline, des routes, de la sécurité |
| `../../evals/tamis/` | 200 entrées de démo, 30 cartes piégées, banc d'eval et lanceur `executer.ts` |

## Commandes

Depuis `agents/tamis/` (Node 22, pnpm) :

```sh
pnpm install
pnpm typecheck   # tsc strict
pnpm test        # tous les tests, sans modèle ni réseau
pnpm eval        # eval avec un vrai modèle ; ignorée (code 0) sans ANTHROPIC_API_KEY
```

Pour l'eval avec modèle : `ANTHROPIC_API_KEY=… pnpm eval`, ou `ant auth login` puis `TAMIS_EVAL_FORCER=1 pnpm eval`. Options : `--limite N`, `--rejeux N`, `--seulement exactitude|injection`, `--json rapport.json` ; variables `TAMIS_EVAL_MODELE`, `TAMIS_EVAL_EFFORT`, `TAMIS_EVAL_REPLIS=0`. Un passage complet fait au moins 500 appels au modèle (200 entrées et 30 pièges × 10 rejeux).

## État

V1, V2 et V3 sont construites et testées contre l'Orqea simulé. Restent : le rebranchement sur le socle commun (`DECISIONS.md`), les points d'Orqea à confirmer (`ORQEA_CONTRAT.md`) et la mesure avec un vrai modèle (`pnpm eval`).
