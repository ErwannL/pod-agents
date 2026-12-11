// API publique du socle `@pod/core`.
// La construction d'un UserContext est réservée à la passerelle : `@pod/core/gateway`.

export type { Delegation, Trigger, UserContext, UserIdentity } from "./context.ts";
export { TRIGGERS, isUserContext } from "./context.ts";

export {
  DEFAULT_DAILY_LIMIT,
  FORBIDDEN_TOOL_NAMES,
  allToolsOf,
  defineAgent,
  isAgentDefinition,
  loadAgent,
  loadAgentsFromDirectory,
  toolsFor,
  type AgentConfig,
  type AgentDefinition,
  type AnswerReview,
  type AnswerReviewer,
  type AnswerToReview,
  type LoadedAgent,
} from "./agent.ts";

export {
  DEFERRED_REASON,
  DEFERRED_TRIGGERS,
  DeferredAbort,
  isDeferredAbort,
  type DeferredEvent,
  type DeferredHandler,
  type DeferredKeyStore,
  type DeferredRunInput,
  type DeferredRunOutcome,
  type DeferredTrigger,
} from "./deferred.ts";

export { runAgent, buildSystemPrompt, type AgentEvent, type RunAgentOptions, type RunResult, type RunUsage, type StopKind } from "./run.ts";
export { DEFAULT_RUN_LIMITS, HARD_RUN_LIMITS, STANDARD_RUN_LIMITS, type RunLimits } from "./limits.ts";
export { systemMessage, type SystemMessageKey } from "./messages.ts";

export type {
  AgentToolset,
  ToolExecutionEnv,
  ToolExecutionResult,
  ToolInvocation,
  ToolOutcome,
} from "./toolset.ts";

export {
  DEFAULT_RESULT_LIMITS,
  createStreamSanitizer,
  sanitizeModelText,
  shapeToolResult,
  type ResultLimits,
  type ShapedResult,
  type StreamSanitizer,
} from "./guardrails.ts";

export {
  DEFAULT_BOARD_URL_TEMPLATE,
  DEFAULT_CARD_URL_TEMPLATE,
  createLinkPolicy,
  type LinkPolicy,
  type LinkPolicyOptions,
} from "./links.ts";

export {
  ALLOWED_FIELDS,
  createLogger,
  createMemoryLogger,
  nullLogger,
  scrub,
  type LogFields,
  type LogLevel,
  type LogSink,
  type Logger,
  type LoggerOptions,
} from "./logger.ts";

export { ConfigError, ModelError, OrqeaError, type OrqeaErrorCode } from "./errors.ts";

export { OrqeaClient, type OrqeaClientOptions, type OrqeaReader, type OrqeaWriter, type RouteParams } from "./orqea/client.ts";
export { ORQEA_ROUTES, TOOL_ROUTE_KEYS, WORKSPACE_ROUTE_KEYS, type OrqeaRoute, type OrqeaRouteKey, type OrqeaRouteStatus, type ToolRouteKey } from "./orqea/routes.ts";

export type {
  Effort,
  HistoryMessage,
  ModelProvider,
  ModelSession,
  ModelStreamEvent,
  ModelTurn,
  ModelTurnStream,
  ModelUsage,
  SessionOptions,
  StopReason,
  ToolCall,
  ToolResultForModel,
  ToolSpec,
} from "./model/types.ts";
export { createAnthropicProvider, type AnthropicProviderOptions } from "./model/anthropic.ts";
export { createOrqeaAutoProvider, type OrqeaAutoOptions } from "./model/orqeaAuto.ts";
export {
  EnvAiSourceProvider,
  ModelResolver,
  OrqeaAiSourceProvider,
  type AiSource,
  type AiSourceProvider,
  type ModelRequest,
  type ModelResolverOptions,
  type ResolvedModel,
} from "./model/resolver.ts";
export {
  createScriptedProvider,
  type ScriptStep,
  type ScriptedProvider,
  type ScriptedRequest,
  type ScriptedTurn,
} from "./model/scripted.ts";
