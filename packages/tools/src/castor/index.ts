/**
 * Outils de Castor, l'agent développeur du Pod (cahier : docs/agents/castor.md ; contrat avec Orqea :
 * docs/agents/castor-contrat-orqea.md). Ils sont enregistrés dans `createDefaultRegistry` comme les
 * outils partagés ; l'agent (`agents/castor/agent.ts`) déclare ceux de sa version (V1, V2, V3).
 *
 * | Outil                 | Niveau      | Version | Écrit                                          |
 * | --------------------- | ----------- | ------- | ---------------------------------------------- |
 * | get_task (socle)      | read        | V1      | rien                                           |
 * | get_code_context      | read        | V1      | rien                                           |
 * | open_run              | read        | V1      | copie de travail du run (`workspace`)          |
 * | list_tree             | read        | V1      | rien                                           |
 * | read_file             | read        | V1      | rien                                           |
 * | search_repo           | read        | V1      | rien                                           |
 * | apply_patch           | read        | V1      | copie de travail du run (`workspace`)          |
 * | finish_run            | read        | V1      | copie de travail du run (`workspace`)          |
 * | propose_pull_request  | propose     | V1      | rien (le front ouvre la PR après confirmation) |
 * | propose_code_plan     | propose     | V2      | brouillon de plan sur le run (`workspace`)     |
 * | get_ci_run            | read        | V3      | rien                                           |
 * | propose_ci_fix        | propose     | V3      | rien (le front pousse après confirmation)      |
 * | push_ci_fix           | delegated   | V3      | commit de correction, sous délégation (SEC-14) |
 */

import type { ToolDefinition } from "../registry.ts";
import { getCiRun, proposeCiFix, pushCiFix } from "./tools/ci.ts";
import { proposeCodePlan, proposePullRequest } from "./tools/propose.ts";
import { applyPatch, listTree, readFile, searchRepo } from "./tools/repo.ts";
import { finishRun, getCodeContext, openRun } from "./tools/run.ts";

export { castorApi, parseCiRun, parseCodeContext, parseRun } from "./api.ts";
export type * from "./api.ts";
export * from "./config.ts";
export * from "./delegation.ts";
export * from "./diff.ts";
export { MESSAGES, castorError, translateOrqeaError, type CastorErrorCode } from "./errors.ts";
export * from "./operations.ts";
export * from "./paths.ts";
export * from "./redact.ts";
export { UNTRUSTED_NOTICE, level1Files } from "./tools/common.ts";
export { PLAN_FIRST_GUIDANCE } from "./tools/run.ts";
export { applyPatch, finishRun, getCiRun, getCodeContext, listTree, openRun, proposeCiFix, proposeCodePlan, proposePullRequest, pushCiFix, readFile, searchRepo };

/** Outils propres à Castor (enregistrés dans le registre par défaut). `get_task` est celui du socle. */
export const CASTOR_TOOLS: readonly ToolDefinition[] = [
  getCodeContext,
  openRun,
  listTree,
  readFile,
  searchRepo,
  applyPatch,
  finishRun,
  proposePullRequest,
  proposeCodePlan,
  getCiRun,
  proposeCiFix,
  pushCiFix,
] as unknown as readonly ToolDefinition[];

export const CASTOR_V1_TOOLS = [
  "get_task",
  "get_code_context",
  "open_run",
  "list_tree",
  "read_file",
  "search_repo",
  "apply_patch",
  "finish_run",
  "propose_pull_request",
] as const;
export const CASTOR_V2_TOOLS = ["propose_code_plan"] as const;
export const CASTOR_V3_TOOLS = ["get_ci_run", "propose_ci_fix", "push_ci_fix"] as const;

/** Outils que l'agent déclare selon sa configuration (V2 et V3 derrière `CASTOR_PLAN_FIRST` / `CASTOR_CI_REPAIR`). */
export function castorToolNames(config: { planFirst: boolean; ciRepair: boolean }): string[] {
  return [...CASTOR_V1_TOOLS, ...(config.planFirst ? CASTOR_V2_TOOLS : []), ...(config.ciRepair ? CASTOR_V3_TOOLS : [])];
}

/**
 * Gestes que Castor n'a jamais, quelle que soit la configuration : passe-plat vers l'API (SEC-04),
 * pousser ou fusionner hors délégation, shell libre.
 */
export const CASTOR_FORBIDDEN_TOOLS: readonly string[] = [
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
