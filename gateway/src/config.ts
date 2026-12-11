// Configuration de la passerelle, lue dans l'environnement et validée au démarrage.
// Aucun secret n'est journalisé ; `describeConfig` n'expose que des booléens.

import { ConfigError } from "@pod/core";

export interface GatewayConfig {
  port: number;
  /** URL interne du backend Orqea (réseau Docker), ex. `http://backend:3000`. */
  orqeaApiUrl: string;
  /** Origine publique d'Orqea, pour les liens vers les cartes (`https://orqea.dev`). */
  orqeaPublicUrl: string;
  cardUrlTemplate?: string;
  boardUrlTemplate?: string;
  extraLinkHosts: string[];
  orqeaTimeoutMs: number;
  anthropicApiKey?: string;
  anthropicBaseUrl?: string;
  anthropicServerFallback: boolean;
  defaultModel: string;
  orqeaAutoUrl?: string;
  orqeaAutoModel: string;
  orqeaAutoApiKey?: string;
  /** `env` (défaut) : la configuration du serveur choisit ; `orqea` : Orqea choisit par utilisateur. */
  aiSource: "env" | "orqea";
  /** `orqea` (défaut) : quota IA du plan décompté par Orqea ; `off` : développement seulement. */
  planQuota: "orqea" | "off";
  upgradeUrl: string | null;
  redisUrl?: string;
  databaseUrl?: string;
  migrateDatabase: boolean;
  secrets: { runs?: string; erasure?: string; admin?: string };
  /**
   * Secret du Pod auprès d'Orqea (`ORQEA_POD_SERVICE_SECRET`) : routes de service de l'exécuteur
   * différé (délégation et jeton délégué, arrêt). Sans lui (ou sans `POD_RUNS_SECRET`), pas d'exécuteur :
   * `POST /agents/:id/runs` répond 501.
   */
  orqeaServiceSecret?: string;
  /** Exécutions différées simultanées par instance (`POD_DEFERRED_CONCURRENCY`, 4 par défaut). */
  deferredConcurrency: number;
  disabledAgents: string[];
  dailyLimits: Record<string, number>;
  retentionDays: number;
  identityCacheMs: number;
  maxStreamsPerUser: number;
  logLevel: "debug" | "info" | "warn" | "error";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const str = (name: string): string | undefined => {
    const v = env[name]?.trim();
    return v ? v : undefined;
  };
  const required = (name: string): string => {
    const v = str(name);
    if (!v) throw new ConfigError(`Variable d'environnement manquante : ${name}.`);
    return v;
  };
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = str(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} doit être un entier entre ${min} et ${max}.`);
    return n;
  };
  const oneOf = <T extends string>(name: string, values: readonly T[], fallback: T): T => {
    const raw = str(name) ?? fallback;
    if (!values.includes(raw as T)) throw new ConfigError(`${name} doit valoir ${values.join(" ou ")}.`);
    return raw as T;
  };
  const secret = (name: string): string | undefined => {
    const v = str(name);
    if (v !== undefined && v.length < 32) throw new ConfigError(`${name} doit faire au moins 32 caractères.`);
    return v;
  };
  const list = (name: string): string[] =>
    (str(name) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const dailyLimits: Record<string, number> = {};
  for (const [name, value] of Object.entries(env)) {
    const m = /^POD_DAILY_LIMIT_([A-Z][A-Z0-9_]*)$/.exec(name);
    if (!m || !value) continue;
    dailyLimits[m[1]!.toLowerCase().replace(/_/g, "-")] = int(name, 0, 0, 10_000);
  }

  const config: GatewayConfig = {
    port: int("PORT", 8080, 1, 65_535),
    orqeaApiUrl: required("ORQEA_API_URL"),
    orqeaPublicUrl: required("ORQEA_PUBLIC_URL"),
    extraLinkHosts: list("ORQEA_EXTRA_LINK_HOSTS"),
    orqeaTimeoutMs: int("ORQEA_TIMEOUT_MS", 8_000, 500, 30_000),
    anthropicServerFallback: str("POD_ANTHROPIC_FALLBACK") !== "off",
    defaultModel: str("POD_DEFAULT_MODEL") ?? "claude-sonnet-5-5",
    orqeaAutoModel: str("ORQEA_AUTO_MODEL") ?? "auto",
    aiSource: oneOf("POD_AI_SOURCE", ["env", "orqea"] as const, "env"),
    planQuota: oneOf("POD_PLAN_QUOTA", ["orqea", "off"] as const, "orqea"),
    upgradeUrl: str("ORQEA_UPGRADE_URL") ?? null,
    migrateDatabase: str("POD_DB_MIGRATE") === "1",
    secrets: {},
    disabledAgents: list("POD_DISABLED_AGENTS"),
    dailyLimits,
    retentionDays: int("POD_RETENTION_DAYS", 90, 1, 90),
    identityCacheMs: int("POD_IDENTITY_CACHE_SECONDS", 60, 0, 60) * 1_000,
    maxStreamsPerUser: int("POD_MAX_STREAMS_PER_USER", 2, 1, 10),
    deferredConcurrency: int("POD_DEFERRED_CONCURRENCY", 4, 1, 32),
    logLevel: oneOf("LOG_LEVEL", ["debug", "info", "warn", "error"] as const, "info"),
  };
  const optional: Array<[keyof GatewayConfig, string]> = [
    ["cardUrlTemplate", "ORQEA_CARD_URL_TEMPLATE"],
    ["boardUrlTemplate", "ORQEA_BOARD_URL_TEMPLATE"],
    ["anthropicApiKey", "ANTHROPIC_API_KEY"],
    ["anthropicBaseUrl", "ANTHROPIC_BASE_URL"],
    ["orqeaAutoUrl", "ORQEA_AUTO_URL"],
    ["orqeaAutoApiKey", "ORQEA_AUTO_API_KEY"],
    ["redisUrl", "REDIS_URL"],
    ["databaseUrl", "DATABASE_URL"],
  ];
  for (const [key, name] of optional) {
    const v = str(name);
    if (v !== undefined) (config as unknown as Record<string, unknown>)[key] = v;
  }
  const runs = secret("POD_RUNS_SECRET");
  const erasure = secret("POD_ERASURE_SECRET");
  const admin = secret("POD_ADMIN_SECRET");
  if (runs) config.secrets.runs = runs;
  if (erasure) config.secrets.erasure = erasure;
  if (admin) config.secrets.admin = admin;
  const service = secret("ORQEA_POD_SERVICE_SECRET");
  if (service) config.orqeaServiceSecret = service;
  const distinct = [runs, erasure, admin, service].filter(Boolean);
  if (new Set(distinct).size !== distinct.length) throw new ConfigError("Chaque route de service a son propre secret.");
  if (!config.anthropicApiKey && !config.orqeaAutoUrl && config.aiSource === "env") {
    throw new ConfigError("Aucune source de modèle : définir ANTHROPIC_API_KEY ou ORQEA_AUTO_URL.");
  }
  return config;
}

/** Résumé sans secret (booléens seulement), journalisé au démarrage. */
export function describeConfig(c: GatewayConfig): string {
  const yes = (v: unknown) => (v ? "oui" : "non");
  return [
    `aiSource=${c.aiSource}`,
    `planQuota=${c.planQuota}`,
    `anthropic=${yes(c.anthropicApiKey)}`,
    `orqeaAuto=${yes(c.orqeaAutoUrl)}`,
    `redis=${yes(c.redisUrl)}`,
    `mysql=${yes(c.databaseUrl)}`,
    `runs=${yes(c.secrets.runs)}`,
    `erasure=${yes(c.secrets.erasure)}`,
    `admin=${yes(c.secrets.admin)}`,
    `deferred=${yes(c.secrets.runs && c.orqeaServiceSecret)}`,
  ].join(" ");
}
