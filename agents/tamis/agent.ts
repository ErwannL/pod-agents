// agents/tamis/agent.ts — déclaration de Tamis, l'agent de tri du Pod (cahier : docs/agents/tamis.md).
//
// Configuration au format du socle (`defineAgent` de `@pod/core`) ; le catalogue
// (`agents/index.ts`) la charge avec les autres agents. Les déclencheurs `event` et
// `schedule` passent par l'exécuteur différé de la passerelle (`POST /agents/tamis/runs`),
// qui appelle `runDeferred` (`src/differe.ts`). Le reste du code (pipeline, routes de
// l'interface) est dans `src/` ; ce qui manque encore au socle est dans `src/socle.ts`.
import { defineAgent } from "@pod/core";
import { CONFIG_TAMIS } from "./src/config.ts";
import { executerTamisDiffere } from "./src/differe.ts";

/**
 * Outils que le modèle peut appeler, tous enregistrés dans le registre par défaut de
 * `@pod/tools` (et donc éprouvés par la suite de cloisonnement : `propose_*` en
 * conversation, `apply_triage` sous délégation). Les lectures (carte, listes,
 * étiquettes, priorités, recherche de doublons bornée au board) sont faites par le code
 * avant le modèle, par le lecteur du client Orqea du socle : ce ne sont pas des outils du
 * modèle.
 */
export const OUTILS_TAMIS = [
  "propose_triage", // V1 : suggestion, listes fermées revalidées par le handler
  "apply_triage", // V2 : seule écriture sans clic du Pod (niveau `delegated`), sous délégation
  "propose_merge", // V3 : toujours sur confirmation
  "propose_move_board", // V3 : toujours sur confirmation
] as const;

/** Parmi eux, l'outil de niveau `delegated` : refusé en conversation, joué sous délégation. */
export const OUTILS_DELEGUES_TAMIS = ["apply_triage"] as const;

export default defineAgent({
  id: "tamis",
  name: "Tamis",
  description: "Trie les cartes qui arrivent dans une liste : étiquettes, priorité, liste, doublons.",
  // Résolu comme dans Orqea (clé de l'utilisateur, sinon Orqea Auto). Le cahier recommande
  // un modèle léger (classification appelée souvent), sans jamais l'imposer.
  model: "auto",
  recommendedModel: "claude-haiku-5-5",
  systemPrompt: "./prompt.md",
  tools: OUTILS_TAMIS,
  // Tamis n'a pas de conversation : ses outils sont ceux de ses deux déclencheurs. Le
  // pipeline n'en montre au modèle que ceux de la carte (`toolset(noms)` de l'exécuteur).
  toolsByTrigger: { event: OUTILS_TAMIS, schedule: OUTILS_TAMIS },
  maxIterations: CONFIG_TAMIS.maxIterations,
  triggers: ["event", "schedule"],
  runDeferred: (input) => executerTamisDiffere(input),
  limits: {
    maxDurationMs: CONFIG_TAMIS.dureeExecutionMs,
    maxTotalTokens: CONFIG_TAMIS.jetonsExecution,
    maxOutputTokensPerCall: CONFIG_TAMIS.maxTokensSortie,
    maxToolCallsPerIteration: CONFIG_TAMIS.appelsParTour,
    toolTimeoutMs: CONFIG_TAMIS.delaiOutilMs,
  },
  limitsRationale:
    "docs/agents/tamis.md, « Déclencheurs » : le lot horaire rattrape en une exécution ce qui a été manqué " +
    "par une délégation (panne, quota, plafond), jusqu'à 50 cartes. Chaque carte reste bornée par Tamis " +
    "(30 s, 3 itérations, « Exigences non fonctionnelles ») ; le lot s'arrête avant une carte qui ne tiendrait " +
    "plus dans 5 min ou 400 000 jetons, et la suite attend le lot suivant.",
});
