/**
 * Déclaration de Castor, sans dépendance au socle : `agent.ts` la passe à `defineAgent`,
 * les tests la vérifient directement.
 */

import type { CastorConfig } from "./config.js";
import { castorToolsFor } from "./tools.js";

export interface CastorAgentConfig {
  id: "castor";
  name: "Castor";
  model: "auto";
  systemPrompt: "./prompt.md";
  tools: string[];
  maxIterations: number;
  triggers: ["chat"];
}

export function castorAgentConfig(config: CastorConfig): CastorAgentConfig {
  return {
    id: "castor",
    name: "Castor",
    // Résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). Recommandé : le meilleur modèle de code disponible.
    model: "auto",
    systemPrompt: "./prompt.md",
    tools: castorToolsFor(config.tools).map((tool) => tool.name),
    maxIterations: config.maxIterations,
    // V1/V2 : conversation. V3 (réparation de CI déléguée) ajoutera "event" avec une délégation SEC-14.
    triggers: ["chat"],
  };
}
