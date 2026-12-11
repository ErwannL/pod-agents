/**
 * Trace des appels d'outils d'une exécution d'Écho, telle que le modèle l'a vue : le résultat est
 * le JSON mis aux limites par le registre du socle (`ToolExecutionResult.content`), relu. C'est
 * sur cette trace que le vérificateur contrôle chiffres, liens et sources.
 */

import type { ToolExecutionResult, ToolInvocation, ToolOutcome } from "@pod/core";

export type ToolCallResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: { readonly code: ToolOutcome; readonly message: string } };

export interface ToolCallRecord {
  readonly tool: string;
  readonly args: unknown;
  readonly result: ToolCallResult;
}

/** Trace d'un appel à partir de ce que le registre a renvoyé au modèle. */
export function recordOf(call: ToolInvocation, result: ToolExecutionResult): ToolCallRecord {
  let payload: unknown = null;
  try {
    payload = JSON.parse(result.content);
  } catch {
    // contenu illisible : traité comme une erreur sans message
  }
  if (!result.isError) return { tool: call.name, args: call.input, result: { ok: true, data: payload } };
  const message =
    typeof payload === "object" && payload !== null && typeof (payload as { message?: unknown }).message === "string"
      ? (payload as { message: string }).message
      : "";
  return { tool: call.name, args: call.input, result: { ok: false, error: { code: result.outcome, message } } };
}
