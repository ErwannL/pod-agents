/**
 * Exécution d'un outil de Castor : plafond de temps, validation des arguments, handler,
 * masquage des secrets, journal sans contenu. Tout appel d'outil passe par ici.
 */

import { recordCapReached } from "./lifecycle.js";
import { createRedactor } from "./redact.js";
import { validateArgs } from "./schema.js";
import { isPastDeadline } from "./session.js";
import { fail, type CastorToolDeps, type CastorToolResult, type CastorToolSpec } from "./types.js";

const defaultRedactor = createRedactor();

export async function executeCastorTool(
  spec: CastorToolSpec,
  rawArgs: unknown,
  deps: CastorToolDeps,
): Promise<CastorToolResult> {
  const started = deps.now();
  deps.session.toolCalls += 1;

  let result: CastorToolResult;
  if (isPastDeadline(deps.session, started)) {
    deps.log.log({ event: "castor.guard", guard: "cap", tool: spec.name });
    await recordCapReached(deps, "time");
    result = fail(
      "CAP_REACHED",
      "Plafond de temps du run atteint : n'appelez plus d'outil. Dites à l'utilisateur ce qui a été fait et ce qui reste.",
    );
  } else {
    const validated = validateArgs(spec.inputSchema, rawArgs);
    if (!validated.ok) {
      result = fail("INVALID_ARGUMENT", `Arguments refusés : ${validated.reason}.`);
    } else {
      try {
        result = await spec.handler(validated.value, deps);
      } catch {
        result = fail("UPSTREAM_ERROR", "Erreur interne de l'outil : arrêtez-vous et signalez-le à l'utilisateur.");
      }
    }
  }

  const redactor = deps.redactor ?? defaultRedactor;
  const safe = redactor.value(result);
  if (JSON.stringify(safe) !== JSON.stringify(result)) {
    deps.log.log({ event: "castor.guard", guard: "secret_redacted", tool: spec.name });
  }
  if (safe.ok && safe.proposal) {
    // La proposition gardée dans la session doit être la version masquée.
    const index = deps.session.proposals.lastIndexOf(result.ok ? (result.proposal ?? safe.proposal) : safe.proposal);
    if (index >= 0) deps.session.proposals[index] = safe.proposal;
  }

  deps.log.log(
    safe.ok
      ? { event: "castor.tool", tool: spec.name, effect: spec.effect, durationMs: Math.max(0, deps.now() - started), ok: true }
      : {
          event: "castor.tool",
          tool: spec.name,
          effect: spec.effect,
          durationMs: Math.max(0, deps.now() - started),
          ok: false,
          code: safe.error.code,
        },
  );
  return safe;
}
