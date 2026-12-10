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
  | "error";

export type RunMode = "code" | "plan";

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
