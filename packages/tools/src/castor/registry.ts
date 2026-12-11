/**
 * Registre des outils de Castor, par version. V1 : toujours ; V2 (plan d'abord) et V3
 * (réparation de CI) : derrière la configuration.
 */

import { getCiRunTool, proposeCiFixTool } from "./tools/ci.js";
import { proposeCodePlanTool, proposePullRequestTool } from "./tools/propose.js";
import { getTaskTool, listTreeTool, readFileTool, searchRepoTool } from "./tools/read.js";
import { applyPatchTool, finishTool } from "./tools/workspace.js";
import type { CastorToolSpec, CastorToolsConfig } from "./types.js";

export const CASTOR_V1_TOOLS: readonly CastorToolSpec[] = [
  getTaskTool,
  listTreeTool,
  readFileTool,
  searchRepoTool,
  applyPatchTool,
  finishTool,
  proposePullRequestTool,
];

export const CASTOR_V2_TOOLS: readonly CastorToolSpec[] = [proposeCodePlanTool];

export const CASTOR_V3_TOOLS: readonly CastorToolSpec[] = [getCiRunTool, proposeCiFixTool];

export const ALL_CASTOR_TOOLS: readonly CastorToolSpec[] = [...CASTOR_V1_TOOLS, ...CASTOR_V2_TOOLS, ...CASTOR_V3_TOOLS];

/**
 * Outils qui ne doivent jamais être enregistrés pour Castor : passe-plat vers l'API (SEC-04),
 * et gestes hors périmètre (pousser, fusionner, shell libre).
 */
export const FORBIDDEN_TOOL_NAMES: readonly string[] = [
  "orqea_api",
  "git_push",
  "push",
  "merge",
  "merge_pull_request",
  "run_shell",
  "shell",
  "bash",
  "exec",
  "http_request",
  "fetch_url",
  "sql",
];

export function castorToolsFor(config: Pick<CastorToolsConfig, "planFirst" | "ciRepair">): CastorToolSpec[] {
  return [
    ...CASTOR_V1_TOOLS,
    ...(config.planFirst ? CASTOR_V2_TOOLS : []),
    ...(config.ciRepair ? CASTOR_V3_TOOLS : []),
  ];
}
