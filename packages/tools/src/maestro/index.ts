/**
 * Outils de Maestro (`packages/tools/src/maestro`).
 *
 * Outils propres à Maestro : `list_board_tasks`, `list_members`, `get_workload` (lecture),
 * `propose_plan`, `propose_rule` (proposition). Les outils de lecture partagés
 * (`list_boards`, `list_lists`, `list_labels`, `list_priorities`, `get_task`) sont au socle :
 * Maestro les cite par leur nom (`agents/maestro/agent.ts`).
 */
import { getWorkload } from "./get-workload.js";
import { listBoardTasks } from "./list-board-tasks.js";
import { listMembers } from "./list-members.js";
import type { AnyMaestroTool } from "./ports.js";
import { proposePlan } from "./propose-plan.js";
import { proposeRule } from "./propose-rule.js";

export const MAESTRO_TOOLS = [listBoardTasks, listMembers, getWorkload, proposePlan, proposeRule] as const satisfies readonly AnyMaestroTool[];

export type MaestroToolName = (typeof MAESTRO_TOOLS)[number]["name"];

/** Outils de lecture partagés, fournis par le socle. */
export const SHARED_READ_TOOLS = ["list_boards", "list_lists", "list_labels", "list_priorities", "get_task"] as const;

export { getWorkload, listBoardTasks, listMembers, proposePlan, proposeRule };
export * from "./ports.js";
export { LIMITS } from "./limits.js";
export { ROUTES, WRITE_ROUTES } from "./routes.js";
export type { BoardSnapshot, CardState, ListInfo, MemberInfo } from "./board-data.js";
export type { PlanProposal, ProposalRow } from "./plan/proposal.js";
export { buildPlanProposal, compileSelection, MAESTRO_AGENT_HEADER, MAESTRO_PROPOSAL_HEADER } from "./plan/proposal.js";
export { compilePlan } from "./plan/compile.js";
export { buildUndo } from "./plan/undo.js";
export { createdIdFrom, resolveStep, type RefMap, type ResolvedRequest } from "./plan/resolve.js";
export { schemaIssues } from "./plan/schema.js";
export type * from "./plan/types.js";
export type { RuleProposal } from "./propose-rule.js";
