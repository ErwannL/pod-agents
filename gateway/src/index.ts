// API de la passerelle, pour les tests et une intégration éventuelle (le démarrage est dans main.ts).

export { createApp, DEFAULT_MAX_STREAMS_PER_USER, MAX_MESSAGE_LENGTH, runEventSchema, type DeferredRunRequest, type DeferredRunner, type GatewayDeps, type RunEvent } from "./app.ts";
export { MAX_IDENTITY_CACHE_MS, PodAuthenticator, bearerToken, parseIdentity, secretMatches, type Identity } from "./auth.ts";
export { LogAlertSink, type AlertKind, type AlertSink, type PodAlert } from "./alerts.ts";
export { describeConfig, loadConfig, type GatewayConfig } from "./config.ts";
export { MysqlConversationStore, type SqlExecutor } from "./conversations/mysqlStore.ts";
export { CONVERSATION_ID, MemoryConversationStore, conversationTitle, type Conversation, type ConversationStore, type StoredMessage } from "./conversations/store.ts";
export {
  AGENT_KEY_DONE_TTL_S,
  DEFERRED_RUN_TTL_S,
  DeferredBusyError,
  GatewayDeferredRunner,
  MAX_PROBED_BOARDS,
  QUOTA_ALERT_SILENCE_S,
  agentKeysPrefix,
  deferredInstruction,
  deferredRunKey,
  type DeferredRunReport,
  type DeferredRunnerOptions,
  type DeferredStatus,
} from "./deferred.ts";
export { OrqeaDelegationSource, parseDelegationGrant, type DelegationRedeem, type DelegationSource } from "./delegations.ts";
export { AgentDailyCap, OrqeaPlanQuota, UnlimitedPlanQuota, type PlanQuota, type QuotaDecision } from "./quota.ts";
export { RETENTION_DAYS, purgeOnce, startRetentionPurge } from "./retention.ts";
export { RunRegistry } from "./runs.ts";
export { MemorySharedState, type SharedState } from "./state/sharedState.ts";
export { RedisSharedState } from "./state/redisState.ts";
export { AgentSwitchboard } from "./switches.ts";
