/**
 * Outils de Maestro (`packages/tools/src/maestro`).
 *
 * Outils propres à Maestro, enregistrés dans le registre du socle par `createDefaultRegistry` :
 * `list_board_cards`, `list_members`, `get_workload` (lecture), `propose_plan`, `propose_rule`
 * (proposition `@pod/proposals`). Les lectures partagées (`list_boards`, `list_lists`,
 * `list_labels`, `list_priorities`, `get_task`) sont celles du socle (`read.ts`) : Maestro les cite
 * par leur nom (`agents/maestro/agent.ts`).
 */
export { MAESTRO_TOOLS, failureMessage, getWorkloadTool, listBoardCardsTool, listMembersTool, proposePlanTool, proposeRuleTool } from "./tools.ts";

/** Outils de lecture partagés, fournis par le socle. */
export const SHARED_READ_TOOLS = ["list_boards", "list_lists", "list_labels", "list_priorities", "get_task"] as const;

export type { MaestroToolContext, ToolErrorCode, ToolFailure, ValidationIssue } from "./ports.ts";
export { LIMITS } from "./limits.ts";
export { WRITE_ROUTES } from "./routes.ts";
export type { BoardSnapshot, CardState, ListInfo, MemberInfo } from "./board-data.ts";
export {
  MAESTRO_AGENT_HEADER,
  MAESTRO_PROPOSAL_HEADER,
  PLAN_OPERATION,
  addDeltas,
  buildPlanBody,
  fitsInProposal,
  planBodyBytes,
  planBodySchema,
  planSummary,
  selectRows,
  sparseDelta,
  type MetricsDelta,
  type PlanBody,
  type ProposalRow,
} from "./plan/proposal.ts";
export { compilePlan } from "./plan/compile.ts";
export { buildUndo } from "./plan/undo.ts";
export { createdIdFrom, resolveStep, type RefMap, type ResolvedRequest } from "./plan/resolve.ts";
export { schemaIssues } from "./plan/schema.ts";
export type * from "./plan/types.ts";
export { RULE_OPERATION, ruleBodySchema, type RuleProposalBody } from "./propose-rule.ts";
export { RULES_CATALOG_SNAPSHOT } from "./rules/catalog-snapshot.ts";
