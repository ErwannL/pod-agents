// Kéa V1 : répond aux questions de l'utilisateur sur ses propres données Orqea, en lecture seule.
// Cahier : docs/agents/kea.md. Aucun outil d'écriture (`propose_*`) en V1 ; `orqea_api` jamais.

import { defineAgent } from "@pod/core";

/**
 * Outils de Kéa V1, tous de niveau `read`. Ceux du cahier (« Outils exposés à Kéa », V1), plus
 * `list_board_tasks` : le résumé d'un board demande ses cartes, quel que soit leur responsable, et
 * `list_my_tasks` ne rend que les cartes assignées (écart documenté dans docs/agents/kea-integration.md).
 */
export const KEA_V1_TOOLS = [
  "list_my_tasks",
  "get_task",
  "search_tasks",
  "list_boards",
  "list_board_tasks",
  "list_lists",
  "list_labels",
  "list_priorities",
  "list_activity",
  "list_notifications",
  "get_timer",
] as const;

export default defineAgent({
  id: "kea",
  name: "Kéa",
  description: "Répond à vos questions sur vos tâches, vos boards, vos échéances et l'activité récente.",
  version: "1.0.0",
  model: "auto",
  recommendedModel: "claude-sonnet-5-5",
  systemPrompt: "./prompt.md",
  tools: KEA_V1_TOOLS,
  maxIterations: 8,
  triggers: ["chat"],
});
