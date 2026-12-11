// agents/tamis/agent.ts — déclaration de Tamis, l'agent de tri du Pod.
import { defineAgent } from "./src/socle.js";
import { creerTamis, lirePromptTamis, stockagePourEnvironnement } from "./src/tamis.js";

export const OUTILS_TAMIS = [
  // Lectures, appelées par le code avant le modèle (pipeline déterministe).
  "get_task",
  "list_lists",
  "list_labels",
  "list_priorities",
  "search_tasks",
  // Sorties du modèle : listes fermées, revalidées par les handlers.
  "propose_triage", // V1
  "apply_triage", // V2, niveau "delegated" : seule écriture sans clic du Pod
  "propose_merge", // V3, toujours sur confirmation
  "propose_move_board", // V3, toujours sur confirmation
] as const;

export default defineAgent({
  id: "tamis",
  name: "Tamis",
  // Résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). Tamis recommande un
  // modèle léger (classification fréquente) sans jamais l'imposer.
  model: "auto",
  recommendedModel: "light",
  systemPrompt: "./prompt.md",
  tools: OUTILS_TAMIS,
  maxIterations: 3,
  triggers: ["event", "schedule"],
  create: (runtime) =>
    creerTamis({
      orqea: runtime.orqea,
      resolveModel: (ctx) => runtime.resolveModel(ctx),
      quota: runtime.quota,
      notifier: runtime.notifier,
      logger: runtime.logger,
      clock: runtime.clock,
      stockage: stockagePourEnvironnement(runtime.environment),
      systemPrompt: lirePromptTamis(),
    }),
});
