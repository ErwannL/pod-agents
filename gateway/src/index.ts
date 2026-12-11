// API de la passerelle, pour les tests et une intégration éventuelle (le démarrage est dans main.ts).

export { createApp, DEFAULT_MAX_STREAMS_PER_USER, MAX_MESSAGE_LENGTH, runEventSchema, type DeferredRunRequest, type DeferredRunner, type GatewayDeps, type RunEvent } from "./app.ts";
export { MAX_IDENTITY_CACHE_MS, PodAuthenticator, bearerToken, parseIdentity, secretMatches, type Identity } from "./auth.ts";
export { describeConfig, loadConfig, type GatewayConfig } from "./config.ts";
export { MysqlConversationStore, type SqlExecutor } from "./conversations/mysqlStore.ts";
export { CONVERSATION_ID, MemoryConversationStore, conversationTitle, type Conversation, type ConversationStore, type StoredMessage } from "./conversations/store.ts";
export { AgentDailyCap, OrqeaPlanQuota, UnlimitedPlanQuota, type PlanQuota, type QuotaDecision } from "./quota.ts";
export { RETENTION_DAYS, purgeOnce, startRetentionPurge } from "./retention.ts";
export { RunRegistry } from "./runs.ts";
export { MemorySharedState, type SharedState } from "./state/sharedState.ts";
export { RedisSharedState } from "./state/redisState.ts";
export { AgentSwitchboard } from "./switches.ts";
