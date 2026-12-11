// Journalisation JSON (une ligne par événement), avec identifiant de corrélation.
//
// Règle : jamais le jeton, la clé API, ni le CONTENU d'une carte (SEC-11, cahier « Journalisation »).
// Le logger ne laisse passer que des champs d'une liste fermée (`ALLOWED_FIELDS`) : un champ inconnu
// est retiré et seul son NOM est signalé dans `_dropped`. Les chaînes sont bornées (120 caractères)
// et passées au crible (jetons Bearer, clés Anthropic, PAT Orqea, secrets déclarés).
// Les identifiants vont dans le corps du log, jamais en label Loki (à régler côté collecteur).

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogValue>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export type LogSink = (line: string) => void;

/** Champs autorisés : des métadonnées, jamais du contenu. */
export const ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  "correlationId",
  "runId",
  "conversationId",
  "agent",
  "userId",
  "trigger",
  "tool",
  "route",
  "method",
  "status",
  "code",
  "outcome",
  "reason",
  "stopReason",
  "durationMs",
  "latencyMs",
  "items",
  "truncated",
  "excludedEncrypted",
  "iteration",
  "iterations",
  "toolCalls",
  "tokensIn",
  "tokensOut",
  "cacheReadTokens",
  "provider",
  "model",
  "source",
  "limit",
  "count",
  "deleted",
  "bytes",
  "attempt",
  "retryable",
  "errorName",
  "port",
  "instance",
  "enabled",
]);

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_STRING = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_PATTERNS: readonly RegExp[] = [
  /bearer\s+\S+/gi,
  /sk-ant-[A-Za-z0-9_-]+/g,
  /orqea_pat_[A-Za-z0-9]+/g,
  /pod_[A-Za-z0-9_-]{16,}/g,
];

export interface LoggerOptions {
  sink?: LogSink;
  level?: LogLevel;
  base?: LogFields;
  /** Valeurs exactes à ne jamais écrire (clé API, secrets de service). */
  secrets?: readonly string[];
  now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const sink: LogSink = options.sink ?? ((line) => process.stdout.write(`${line}\n`));
  const minLevel = LEVELS[options.level ?? "info"];
  const secrets = (options.secrets ?? []).filter((s) => s.length >= 6);
  const now = options.now ?? (() => new Date());

  const make = (base: LogFields): Logger => {
    const write = (level: LogLevel, event: string, fields: LogFields = {}) => {
      if (LEVELS[level] < minLevel) return;
      const entry: Record<string, LogValue | string[]> = {
        ts: now().toISOString(),
        level,
        event: scrub(event, secrets),
      };
      const dropped: string[] = [];
      for (const [key, value] of Object.entries({ ...base, ...fields })) {
        if (value === undefined) continue;
        if (!ALLOWED_FIELDS.has(key)) {
          dropped.push(key);
          continue;
        }
        entry[key] = typeof value === "string" ? scrub(value, secrets) : value;
      }
      if (dropped.length > 0) entry._dropped = dropped;
      sink(JSON.stringify(entry));
    };
    return {
      debug: (e, f) => write("debug", e, f),
      info: (e, f) => write("info", e, f),
      warn: (e, f) => write("warn", e, f),
      error: (e, f) => write("error", e, f),
      child: (fields) => make({ ...base, ...fields }),
    };
  };
  return make(options.base ?? {});
}

export function scrub(value: string, secrets: readonly string[] = []): string {
  let out = value;
  for (const secret of secrets) {
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[redacted]");
  // Longue suite opaque (jeton, clé) : retirée, sauf un UUID (corrélation, conversation).
  out = out.replace(/[A-Za-z0-9_\-+/=]{40,}/g, (m) => (UUID.test(m) ? m : "[redacted]"));
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…` : out;
}

/** Logger silencieux (tests). */
export const nullLogger: Logger = createLogger({ sink: () => {} });

/** Logger qui garde les lignes en mémoire (tests). */
export function createMemoryLogger(level: LogLevel = "debug"): Logger & { lines: string[]; entries(): Record<string, unknown>[] } {
  const lines: string[] = [];
  const logger = createLogger({ sink: (l) => lines.push(l), level });
  return Object.assign(logger, {
    lines,
    entries: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  });
}
