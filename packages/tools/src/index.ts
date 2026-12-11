// `@pod/tools` : registre et outils partagés du Pod.
//
// Ajouter un outil : le déclarer avec `defineTool` (dans read.ts pour une lecture, ou un nouveau
// fichier), l'ajouter à `createDefaultRegistry`, et ajouter sa sonde de cloisonnement dans
// `evals/isolation/probes.ts` (le test échoue tant qu'un outil enregistré n'a pas de sonde).

import { collectActivityTool } from "./collect_activity.ts";
import { depositReportCardTool, notifyAuthorTool } from "./deposit_report.ts";
import { proposeCommentTool, proposeEmailMembersTool, proposeReportCardTool } from "./propose_publication.ts";
import { CASTOR_TOOLS } from "./castor/index.ts";
import { MAESTRO_TOOLS } from "./maestro/index.ts";
import { READ_TOOLS } from "./read.ts";
import { ToolRegistry } from "./registry.ts";
import { enregistrerOutilsTamis } from "./tamis/ecriture.ts";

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
export * from "./collect_activity.ts";
export * from "./propose_publication.ts";
export * from "./deposit_report.ts";
/** Outils et lectures de Tamis (agents/tamis). */
export * as tamis from "./tamis/index.ts";
/** Outils et briques de Castor (agent développeur) : `castor.CASTOR_TOOLS`, `castor.loadCastorConfig`… */
export * as castor from "./castor/index.ts";
// Outils et formats de Maestro (plan, règle, sélection de lignes), pour l'agent, ses tests et ses evals.
export * as maestro from "./maestro/index.ts";

/** Registre complet du Pod : tous les outils partagés. `orqea_api` n'y est jamais. */
export function createDefaultRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of READ_TOOLS) registry.register(tool);
  registry.register(collectActivityTool);
  registry.register(proposeCommentTool).register(proposeReportCardTool).register(proposeEmailMembersTool);
  // Écritures `delegated` (dépôt d'Écho V3) : refusées par le registre hors délégation ; leurs sondes
  // sont jouées sous délégation par le banc commun (`evals/isolation/delegated.ts`).
  registry.register(depositReportCardTool).register(notifyAuthorTool);
  // Tamis : propose_triage, apply_triage (delegated, joué sous délégation par le banc), propose_merge,
  // propose_move_board.
  enregistrerOutilsTamis(registry);
  for (const tool of CASTOR_TOOLS) registry.register(tool);
  // Maestro : list_board_cards, list_members, get_workload, propose_plan, propose_rule.
  for (const tool of MAESTRO_TOOLS) registry.register(tool);
  return registry;
}
