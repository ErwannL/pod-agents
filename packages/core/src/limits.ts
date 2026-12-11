// Plafonds d'une exécution (cahier : 8 itérations par défaut ; SEC-16 : jetons et temps bornés).

import type { ResultLimits } from "./guardrails.ts";

export interface RunLimits {
  /** Tours du modèle au plus (cahier : 8 par défaut). */
  maxIterations: number;
  /** Jetons au plus pour toute l'exécution, entrée + sortie cumulées sur les tours (SEC-16). */
  maxTotalTokens: number;
  /** Durée maximale d'une exécution, en ms (SEC-16). */
  maxDurationMs: number;
  /** Jetons de sortie au plus par appel au modèle. */
  maxOutputTokensPerCall: number;
  /** Délai maximal d'un appel d'outil. */
  toolTimeoutMs: number;
  /** Appels d'outils au plus par tour (au-delà : refusés et dits au modèle). */
  maxToolCallsPerIteration: number;
  /** Messages d'historique renvoyés au modèle au plus. */
  maxHistoryMessages: number;
}

export const DEFAULT_RUN_LIMITS: RunLimits = Object.freeze({
  maxIterations: 8,
  maxTotalTokens: 150_000,
  maxDurationMs: 120_000,
  maxOutputTokensPerCall: 16_000,
  toolTimeoutMs: 10_000,
  maxToolCallsPerIteration: 8,
  maxHistoryMessages: 20,
});

/**
 * Plafonds absolus (SEC-16) : aucun agent ne les dépasse. Au-delà des valeurs « standard » ci-dessous,
 * un agent doit justifier sa dérogation (`limitsRationale`, renvoi à son cahier).
 */
export const HARD_RUN_LIMITS = Object.freeze({
  maxIterations: 50,
  maxTotalTokens: 1_000_000,
  maxDurationMs: 15 * 60_000,
});

/** Au-delà de ces valeurs, une dérogation justifiée est exigée. */
export const STANDARD_RUN_LIMITS = Object.freeze({
  maxIterations: 20,
  maxTotalTokens: DEFAULT_RUN_LIMITS.maxTotalTokens,
  maxDurationMs: DEFAULT_RUN_LIMITS.maxDurationMs,
});

export type { ResultLimits };
