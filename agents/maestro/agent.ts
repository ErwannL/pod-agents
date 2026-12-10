// agents/maestro/agent.ts — Maestro, l'agent d'organisation du Pod (cahier : docs/agents/maestro.md).
import { defineAgent } from "./src/socle.js";

export default defineAgent({
  id: "maestro",
  name: "Maestro",
  version: "1.0.0",
  // Résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). La qualité du plan est tout le
  // produit : avec une clé Anthropic, le meilleur modèle de raisonnement disponible est recommandé.
  model: "auto",
  recommendedModel: "claude-opus-5-5",
  systemPrompt: "./prompt.md",
  tools: [
    // Lecture, outils partagés du socle (packages/tools) : cités par leur nom.
    "list_boards",
    "list_lists",
    "list_labels",
    "list_priorities",
    "get_task",
    // Lecture, propres à Maestro (packages/tools/src/maestro).
    "list_board_tasks",
    "list_members",
    "get_workload",
    // Proposition : rien n'est exécuté par le Pod.
    "propose_plan",
    "propose_rule",
  ],
  maxIterations: 10,
  triggers: ["chat"],
  // Question ouverte (README) : par défaut, tout Maestro suit le quota IA du plan, sans plan payant requis.
  billing: { quota: "plan_ai", requiresPaidPlan: false },
});
