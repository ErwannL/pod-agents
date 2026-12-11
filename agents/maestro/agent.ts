// agents/maestro/agent.ts — Maestro, l'agent d'organisation du Pod (cahier : docs/agents/maestro.md).
import { defineAgent } from "@pod/core";

export default defineAgent({
  id: "maestro",
  name: "Maestro",
  version: "1.0.0",
  description: "Organise le travail : découpe, échéances, charge, priorités, ménage et règles, en plans que vous validez d'un geste.",
  // Résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). La qualité du plan est tout le
  // produit : avec une clé Anthropic, le meilleur modèle de raisonnement disponible est recommandé.
  model: "auto",
  recommendedModel: "claude-opus-5-5",
  effort: "high",
  systemPrompt: "./prompt.md",
  tools: [
    // Lecture, outils partagés du socle (packages/tools) : cités par leur nom.
    "list_boards",
    "list_lists",
    "list_labels",
    "list_priorities",
    "get_task",
    // Lecture, propres à Maestro (packages/tools/src/maestro).
    "list_board_cards",
    "list_members",
    "get_workload",
    // Proposition : rien n'est exécuté par le Pod.
    "propose_plan",
    "propose_rule",
  ],
  maxIterations: 10,
  // SEC-16 : un plan complet (lectures, puis un plan de 50 opérations au plus, éventuellement
  // corrigé une fois) dépasse les 120 s et 150 000 jetons par défaut du socle avec un modèle de
  // raisonnement. Plafonds relevés par la dérogation justifiée du socle, toujours bornés et loin
  // des plafonds absolus (README, « Décisions »).
  limits: { maxDurationMs: 240_000, maxTotalTokens: 250_000 },
  limitsRationale:
    "docs/agents/maestro.md, « Modèles, coûts et quotas » : meilleur modèle de raisonnement (la qualité du plan est tout le produit), " +
    "10 itérations, plans de 50 opérations lus sur tout le board et corrigés au besoin ; un plan complet dépasse 120 s et " +
    "150 000 jetons. Relevés à 240 s et 250 000 jetons (README de Maestro, décision 15).",
  triggers: ["chat"],
  // Question ouverte (README) : par défaut, Maestro suit le quota IA du plan (décompté par la
  // passerelle), sans plan payant requis. Restreindre = renseigner `plans` (ex. ["pro", "team"]).
});
