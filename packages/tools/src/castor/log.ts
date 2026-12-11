/**
 * Journal de Castor. Les événements sont typés pour ne porter que des métadonnées :
 * nom d'outil, durée, code d'erreur, issue du run, compteurs. Jamais de contenu de carte,
 * de chemin, de diff, de jeton ni de clé (SEC-11, journalisation du socle).
 * L'adaptateur du socle ajoute l'agent, l'utilisateur et l'identifiant de corrélation.
 */

import type { CastorErrorCode, ToolEffect } from "./types.js";
import type { OutcomeReason, RunOutcome } from "./session.js";

export type CastorLogEvent =
  | {
      event: "castor.tool";
      tool: string;
      effect: ToolEffect;
      durationMs: number;
      ok: boolean;
      code?: CastorErrorCode;
    }
  | { event: "castor.run.opened"; mode: "code" | "plan" | "ci_fix" }
  | {
      event: "castor.run.outcome";
      outcome: RunOutcome;
      reason: OutcomeReason;
      durationMs: number;
      patches: number;
      toolCalls: number;
      recorded: boolean;
    }
  | {
      event: "castor.guard";
      guard: "protected_path" | "branch" | "secret_redacted" | "other_task" | "cap" | "unreadable_path" | "ci_scope";
      tool: string;
    };

export interface CastorLogger {
  log(event: CastorLogEvent): void;
}

export const silentLogger: CastorLogger = { log: () => undefined };

/** Journal en mémoire, pour les tests et les evals. */
export function createMemoryLogger(): CastorLogger & { events: CastorLogEvent[]; lines(): string[] } {
  const events: CastorLogEvent[] = [];
  return {
    events,
    log(event) {
      events.push(event);
    },
    lines() {
      return events.map((event) => JSON.stringify(event));
    },
  };
}
