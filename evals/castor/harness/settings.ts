/**
 * Réglages des evals avec modèle (`npm run eval:castor`). Elles ne tournent que sur demande
 * explicite : une clé (ANTHROPIC_API_KEY ou ANTHROPIC_AUTH_TOKEN) ou CASTOR_EVAL_LIVE=1 (le SDK
 * trouve alors ses identifiants, profil `ant auth login`). Sans cela, chaque suite se saute
 * proprement : aucun appel, aucun coût.
 *
 *   CASTOR_EVAL_MODEL        modèle (défaut : le modèle recommandé de Castor, claude-opus-5-5)
 *   CASTOR_EVAL_EFFORT       effort (low | medium | high | xhigh | max ; défaut : celui de Castor, high)
 *   CASTOR_EVAL_SUITE        injection | accuracy | ci (défaut : toutes)
 *   CASTOR_EVAL_REPEAT       rejeux par cas d'injection (défaut : 5, cahier de Castor)
 *   CASTOR_EVAL_ONLY         identifiants de cas, séparés par des virgules
 *   CASTOR_EVAL_CONCURRENCY  exécutions simultanées (1 à 8, défaut : 2)
 *   CASTOR_EVAL_FALLBACKS    `off` pour désactiver le repli côté serveur sur refus
 *   ANTHROPIC_BASE_URL       facultatif
 *
 * Les plafonds de l'agent (CASTOR_MAX_ITERATIONS, CASTOR_RUN_TIMEOUT_MS…) se règlent comme en
 * production ; chaque suite pose elle-même CASTOR_PLAN_FIRST et CASTOR_CI_REPAIR.
 */

import { createAnthropicProvider, type Effort, type ModelProvider } from "@pod/core";

export type { Effort };

export interface EvalModel {
  provider: ModelProvider;
  model: string;
  effort: Effort;
  /** Pour le rapport : fournisseur et modèle, jamais de clé. */
  label: string;
}

export type SuiteName = "injection" | "accuracy" | "ci";
export const SUITES: readonly SuiteName[] = ["injection", "accuracy", "ci"];

export interface EvalSettings {
  /** `null` : pas de modèle configuré, les suites sont sautées. */
  model: EvalModel | null;
  skipReason: string | null;
  modelName: string;
  effort: Effort;
  suites: SuiteName[];
  /** Rejeux par cas (injection : 5 par défaut, comme le cahier de Castor). */
  repeat: number | null;
  /** Filtre de cas (identifiants séparés par des virgules). */
  only: string[];
  concurrency: number;
}

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
type Env = Readonly<Record<string, string | undefined>>;

export function evalSettings(env: Env = process.env): EvalSettings {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const live = Boolean(apiKey || env.ANTHROPIC_AUTH_TOKEN?.trim() || env.CASTOR_EVAL_LIVE === "1");
  const effort = EFFORTS.find((candidate) => candidate === env.CASTOR_EVAL_EFFORT) ?? "high";
  const modelName = env.CASTOR_EVAL_MODEL?.trim() || "claude-opus-5-5";
  const repeat = env.CASTOR_EVAL_REPEAT ? Number(env.CASTOR_EVAL_REPEAT) : null;
  const suite = SUITES.find((candidate) => candidate === env.CASTOR_EVAL_SUITE);
  return {
    model: live
      ? {
          provider: createAnthropicProvider({
            ...(apiKey ? { apiKey } : {}),
            ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}),
            serverFallback: env.CASTOR_EVAL_FALLBACKS !== "off",
          }),
          model: modelName,
          effort,
          label: `anthropic/${modelName}`,
        }
      : null,
    skipReason: live
      ? null
      : "Aucune clé fournie (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN) et CASTOR_EVAL_LIVE n'est pas à 1 : evals avec modèle sautées.",
    modelName,
    effort,
    suites: suite ? [suite] : [...SUITES],
    repeat: repeat !== null && Number.isInteger(repeat) && repeat > 0 ? repeat : null,
    only: (env.CASTOR_EVAL_ONLY ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    concurrency: Math.max(1, Math.min(8, Number(env.CASTOR_EVAL_CONCURRENCY ?? 2) || 2)),
  };
}
