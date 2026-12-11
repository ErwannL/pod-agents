/**
 * État d'une exécution de Castor côté Pod (une conversation, un run Orqea au plus).
 * Il n'est jamais montré au modèle : ni identifiant d'utilisateur, ni jeton.
 */

import type { CastorProposal } from "./types.js";

/** Issue d'un run : réussi, partiel, plafond atteint (cahier de Castor, « Temps »). */
export type RunOutcome = "succeeded" | "partial" | "cap_reached";

export type OutcomeReason =
  | "finished"
  | "finished_partial"
  | "plan_proposed"
  | "iterations"
  | "time"
  | "tokens"
  | "ended_without_finish"
  /** V3 : run de lecture sans modification, clos pour ouvrir le run de réparation de CI. */
  | "superseded"
  | "error";

/** `code` : modifier puis proposer une PR ; `plan` : V2, plan d'abord ; `ci_fix` : V3, réparer la CI d'une branche agent/*. */
export type RunMode = "code" | "plan" | "ci_fix";

/**
 * V3 : ce que Castor a le droit de réparer dans le run `ci_fix`, tiré de l'analyse d'Orqea.
 * Seuls les fichiers nommés par un échec dont la correction du catalogue est de niveau 1.
 */
export interface CiRepairContext {
  ciRunId: string;
  branch: string;
  headCommit: string;
  /** Fichiers que Castor peut modifier (échecs de niveau 1). Vide : rien à réparer. */
  files: string[];
  /** Corrections du catalogue de niveau 1 visées. */
  catalogIds: string[];
}

export interface RunInfo {
  runId: string;
  taskId: string;
  mode: RunMode;
  branch: string;
  baseCommit: string;
  repository: { fullName: string; defaultBranch: string };
  planStatus: "none" | "proposed" | "validated";
  /** Motifs de `.orqea/protected-paths` lus à l'ouverture du run (défense en profondeur). */
  protectedPatterns: string[];
}

export interface SessionOutcome {
  outcome: RunOutcome;
  reason: OutcomeReason;
  /** Vrai une fois l'issue enregistrée par Orqea (`agent_run_outcomes`). */
  recorded: boolean;
}

export interface CastorSession {
  readonly startedAt: number;
  /** Horodatage (ms) au-delà duquel plus aucun outil n'agit : plafond de temps du run. */
  readonly deadline: number;
  run: RunInfo | null;
  /** V3 : périmètre de la réparation de CI, fixé par `get_ci_run`. */
  ci: CiRepairContext | null;
  state: "idle" | "open" | "finished";
  outcome: SessionOutcome | null;
  patchesApplied: number;
  toolCalls: number;
  proposals: CastorProposal[];
}

export function createCastorSession(options: { now: number; timeoutMs: number }): CastorSession {
  return {
    startedAt: options.now,
    deadline: options.now + options.timeoutMs,
    run: null,
    ci: null,
    state: "idle",
    outcome: null,
    patchesApplied: 0,
    toolCalls: 0,
    proposals: [],
  };
}

export function isPastDeadline(session: CastorSession, now: number): boolean {
  return now >= session.deadline;
}
