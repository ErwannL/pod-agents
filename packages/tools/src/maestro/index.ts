/**
 * Outils de Maestro (`packages/tools/src/maestro`).
 *
 * Outils propres à Maestro : `list_board_cards`, `list_members`, `get_workload` (lecture),
 * `propose_plan`, `propose_rule` (proposition). Les outils de lecture partagés
 * (`list_boards`, `list_lists`, `list_labels`, `list_priorities`, `get_task`) sont au socle :
 * Maestro les cite par leur nom (`agents/maestro/agent.ts`).
 */
import { getWorkload } from "./get-workload.ts";
import { listBoardCards } from "./list-board-cards.ts";
import { listMembers } from "./list-members.ts";
import type { AnyMaestroTool } from "./ports.ts";
import { proposePlan } from "./propose-plan.ts";
import { proposeRule } from "./propose-rule.ts";

export const MAESTRO_TOOLS = [listBoardCards, listMembers, getWorkload, proposePlan, proposeRule] as const satisfies readonly AnyMaestroTool[];

export type MaestroToolName = (typeof MAESTRO_TOOLS)[number]["name"];

/** Outils de lecture partagés, fournis par le socle. */
export const SHARED_READ_TOOLS = ["list_boards", "list_lists", "list_labels", "list_priorities", "get_task"] as const;

export { getWorkload, listBoardCards, listMembers, proposePlan, proposeRule };
export * from "./ports.ts";
export { LIMITS } from "./limits.ts";
export { ROUTES, WRITE_ROUTES } from "./routes.ts";
export type { BoardSnapshot, CardState, ListInfo, MemberInfo } from "./board-data.ts";
export type { PlanProposal, ProposalRow } from "./plan/proposal.ts";
export { buildPlanProposal, compileSelection, MAESTRO_AGENT_HEADER, MAESTRO_PROPOSAL_HEADER } from "./plan/proposal.ts";
export { compilePlan } from "./plan/compile.ts";
export { buildUndo } from "./plan/undo.ts";
export { createdIdFrom, resolveStep, type RefMap, type ResolvedRequest } from "./plan/resolve.ts";
export { schemaIssues } from "./plan/schema.ts";
export type * from "./plan/types.ts";
export type { RuleProposal } from "./propose-rule.ts";
