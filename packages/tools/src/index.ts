// `@pod/tools` : registre et outils partagés du Pod.
//
// Ajouter un outil : le déclarer avec `defineTool` (dans read.ts pour une lecture, ou un nouveau
// fichier), l'ajouter à `createDefaultRegistry`, et ajouter sa sonde de cloisonnement dans
// `evals/isolation/probes.ts` (le test échoue tant qu'un outil enregistré n'a pas de sonde).

import { MAESTRO_TOOLS } from "./maestro/index.ts";
import { READ_TOOLS } from "./read.ts";
import { ToolRegistry } from "./registry.ts";

export {
  FORBIDDEN_PROPERTY_PATTERNS,
  GENERIC_PROPERTY_PATTERNS,
  ToolError,
  ToolRegistry,
  assertSafeSchema,
  defineTool,
  jsonSchemaOf,
  schemaPropertyNames,
  type ToolContext,
  type ToolDefinition,
  TOOL_LEVELS,
  type ToolLevel,
  type ToolsetDeps,
} from "./registry.ts";
export * from "./read.ts";
export * as normalize from "./normalize.ts";
// Outils et formats de Maestro (plan, règle, sélection de lignes), pour l'agent, ses tests et ses evals.
export * as maestro from "./maestro/index.ts";

/** Registre complet du Pod : tous les outils partagés. `orqea_api` n'y est jamais. */
export function createDefaultRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of READ_TOOLS) registry.register(tool);
  // Maestro : list_board_cards, list_members, get_workload, propose_plan, propose_rule.
  for (const tool of MAESTRO_TOOLS) registry.register(tool);
  return registry;
}
