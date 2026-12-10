/**
 * Cycle de vie d'un run de Castor : plafond de temps, et enregistrement de l'issue
 * (réussi, partiel, plafond atteint) quand l'exécution se termine sans `finish`.
 * L'issue est enregistrée par Orqea (`agent_run_outcomes`) et visible par l'administrateur.
 */

import type { OutcomeReason, RunOutcome, SessionOutcome } from "./session.js";
import type { CastorToolDeps } from "./types.js";

/** Pourquoi la boucle de l'agent s'est arrêtée. */
export type ExecutionEnd = "completed" | "max_iterations" | "timeout" | "max_tokens" | "refusal" | "error";

function outcomeFor(deps: CastorToolDeps, end: ExecutionEnd): { outcome: RunOutcome; reason: OutcomeReason } {
  switch (end) {
    case "max_iterations":
      return { outcome: "cap_reached", reason: "iterations" };
    case "timeout":
      return { outcome: "cap_reached", reason: "time" };
    case "max_tokens":
      return { outcome: "cap_reached", reason: "tokens" };
    case "refusal":
    case "error":
      return { outcome: "partial", reason: "error" };
    case "completed": {
      const run = deps.session.run;
      if (run?.mode === "plan" && run.planStatus !== "none") return { outcome: "succeeded", reason: "plan_proposed" };
      return { outcome: "partial", reason: "ended_without_finish" };
    }
  }
}

async function record(
  deps: CastorToolDeps,
  outcome: RunOutcome,
  reason: OutcomeReason,
): Promise<SessionOutcome> {
  const { session } = deps;
  const run = session.run;
  let recorded = false;
  if (run) {
    const summary =
      outcome === "cap_reached"
        ? "Run arrêté par Castor : plafond atteint avant la fin."
        : "Run clôturé par Castor sans résumé de l'agent.";
    const result = await deps.api.finishRun(run.runId, { outcome, reason, summary });
    recorded = result.ok && result.value.recorded;
  }
  session.state = "finished";
  session.outcome = { outcome, reason, recorded };
  deps.log.log({
    event: "castor.run.outcome",
    outcome,
    reason,
    durationMs: Math.max(0, deps.now() - session.startedAt),
    patches: session.patchesApplied,
    toolCalls: session.toolCalls,
    recorded,
  });
  return session.outcome;
}

/** Enregistre « plafond atteint » si le run est encore ouvert. */
export async function recordCapReached(
  deps: CastorToolDeps,
  reason: "time" | "iterations" | "tokens",
): Promise<SessionOutcome | null> {
  if (deps.session.state !== "open" || deps.session.outcome) return deps.session.outcome;
  return record(deps, "cap_reached", reason);
}

/**
 * À appeler quand l'exécution se termine, quelle qu'en soit la raison : si le run est encore
 * ouvert (pas de `finish`), son issue est déduite et enregistrée.
 */
export async function finalizeCastorRun(deps: CastorToolDeps, end: ExecutionEnd): Promise<SessionOutcome | null> {
  if (deps.session.outcome) return deps.session.outcome;
  if (deps.session.state !== "open") return null;
  const { outcome, reason } = outcomeFor(deps, end);
  return record(deps, outcome, reason);
}
