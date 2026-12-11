// `@pod/tools` : registre et outils partagés du Pod.
//
// Ajouter un outil : le déclarer avec `defineTool` (dans read.ts pour une lecture, ou un nouveau
// fichier), l'ajouter à `createDefaultRegistry`, et ajouter sa sonde de cloisonnement dans
// `evals/isolation/probes.ts` (le test échoue tant qu'un outil enregistré n'a pas de sonde).

import { CASTOR_TOOLS } from "./castor/index.ts";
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
/** Outils et briques de Castor (agent développeur) : `castor.CASTOR_TOOLS`, `castor.loadCastorConfig`… */
export * as castor from "./castor/index.ts";

/** Registre complet du Pod : tous les outils partagés. `orqea_api` n'y est jamais. */
export function createDefaultRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of READ_TOOLS) registry.register(tool);
  for (const tool of CASTOR_TOOLS) registry.register(tool);
  return registry;
}
