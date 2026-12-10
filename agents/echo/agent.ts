/**
 * Écho — l'agent de comptes rendus du Pod (cahier : docs/agents/echo.md).
 *
 * V1 : rédaction à la demande, aucun outil d'écriture. Les outils V2 (`propose_*`) et le
 * rapport programmé V3 sont définis dans `src/` et branchés quand le socle fournit les
 * propositions et la délégation (voir docs/agents/echo-implementation.md).
 */

import { defineAgent } from "./src/socle.js";

export default defineAgent({
  id: "echo",
  name: "Écho",
  model: "auto", // résolu par Orqea ; recommandé : un modèle de rédaction de milieu de gamme
  systemPrompt: "./prompt.md",
  tools: ["collect_activity", "get_task", "list_boards", "list_lists", "list_labels"],
  maxIterations: 4, // la collecte est faite par un outil, pas par le modèle
  triggers: ["chat"],
});
