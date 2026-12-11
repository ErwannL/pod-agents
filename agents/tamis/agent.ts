// agents/tamis/agent.ts — déclaration de Tamis, l'agent de tri du Pod (cahier : docs/agents/tamis.md).
//
// Configuration seule, au format du socle (`defineAgent` de `@pod/core`) ; le catalogue
// (`agents/index.ts`) la charge avec les autres agents. Le code de l'agent (pipeline,
// déclencheurs, routes) est dans `src/` ; il sera branché par la fabrique d'agent différé
// quand le socle l'aura (voir `src/socle.ts`).
import { defineAgent } from "@pod/core";
import { CONFIG_TAMIS } from "./src/config.ts";

/**
 * Outils que le modèle peut appeler, tous enregistrés dans le registre par défaut de
 * `@pod/tools` (et donc éprouvés par la suite de cloisonnement). Les lectures (carte,
 * listes, étiquettes, priorités, recherche de doublons bornée au board) sont faites par
 * le code avant le modèle, par le lecteur du client Orqea du socle : ce ne sont pas
 * des outils du modèle.
 */
export const OUTILS_TAMIS = [
  "propose_triage", // V1 : suggestion, listes fermées revalidées par le handler
  "propose_merge", // V3 : toujours sur confirmation
  "propose_move_board", // V3 : toujours sur confirmation
] as const;

/**
 * Outil de niveau `delegated` (V2) : seule écriture sans clic du Pod, sous délégation.
 * Il n'est PAS dans `OUTILS_TAMIS` : la passerelle vérifie les outils déclarés contre le
 * registre par défaut, et la suite de cloisonnement du socle appelle chaque outil de ce
 * registre en contexte chat, où un outil délégué est toujours refusé. Il est enregistré
 * par l'adaptateur (`creerRegistreTamis`) et éprouvé en contexte délégué par
 * `test/outils/cloisonnement-delegue.test.ts`. Voir `DECISIONS.md`.
 */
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
  maxIterations: CONFIG_TAMIS.maxIterations,
  triggers: ["event", "schedule"],
  limits: {
    maxDurationMs: CONFIG_TAMIS.delaiSuggestionMs,
    maxOutputTokensPerCall: CONFIG_TAMIS.maxTokensSortie,
    maxToolCallsPerIteration: CONFIG_TAMIS.appelsParTour,
    toolTimeoutMs: CONFIG_TAMIS.delaiOutilMs,
  },
});
