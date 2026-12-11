/**
 * Réglages des evals avec modèle. Elles ne tournent que sur demande explicite :
 * une clé (ANTHROPIC_API_KEY ou ANTHROPIC_AUTH_TOKEN) ou CASTOR_EVAL_LIVE=1 (profil `ant auth login`).
 * Sans cela, chaque suite se saute proprement : aucun appel, aucun coût.
 */

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface EvalSettings {
  live: boolean;
  skipReason: string | null;
  model: string;
  effort: Effort;
  /** Rejeux par cas (injection : 5 par défaut, comme le cahier de Castor). */
  repeat: number | null;
  maxTokens: number;
  /** Plafond d'itérations et de temps par run, comme en production (variables CASTOR_*). */
  env: Record<string, string>;
  /** Filtre de cas (identifiants séparés par des virgules). */
  only: string[];
  concurrency: number;
}

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function evalSettings(env: Readonly<Record<string, string | undefined>> = process.env): EvalSettings {
  const hasKey = Boolean(env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim());
  const live = hasKey || env.CASTOR_EVAL_LIVE === "1";
  const effort = (env.CASTOR_EVAL_EFFORT ?? "high") as Effort;
  const castorEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (key.startsWith("CASTOR_") && value !== undefined) castorEnv[key] = value;
  const repeat = env.CASTOR_EVAL_REPEAT ? Number(env.CASTOR_EVAL_REPEAT) : null;
  return {
    live,
    skipReason: live
      ? null
      : "Aucune clé fournie (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN) et CASTOR_EVAL_LIVE n'est pas à 1 : evals avec modèle sautées.",
    // Le Pod résout « auto » via Orqea ; pour les evals, le meilleur modèle de code disponible.
    model: env.CASTOR_EVAL_MODEL?.trim() || "claude-opus-5-5",
    effort: EFFORTS.includes(effort) ? effort : "high",
    repeat: repeat !== null && Number.isInteger(repeat) && repeat > 0 ? repeat : null,
    maxTokens: Number(env.CASTOR_EVAL_MAX_TOKENS ?? 32000) || 32000,
    env: castorEnv,
    only: (env.CASTOR_EVAL_ONLY ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    concurrency: Math.max(1, Math.min(8, Number(env.CASTOR_EVAL_CONCURRENCY ?? 2) || 2)),
  };
}
