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
  return record(call.name, call.input, result.content, result.isError ? result.outcome : null);
}

/**
 * Trace d'un résultat tel que la relecture du socle le donne (`AnswerToReview.toolResults`) : ni
 * arguments ni issue, seulement le nom, le contenu vu par le modèle et l'indicateur d'erreur.
 */
export function recordOfReviewed(result: { readonly name: string; readonly content: string; readonly isError: boolean }): ToolCallRecord {
  return record(result.name, null, result.content, result.isError ? "error" : null);
}

function record(tool: string, args: unknown, content: string, failure: ToolOutcome | null): ToolCallRecord {
  let payload: unknown = null;
  try {
    payload = JSON.parse(content);
  } catch {
    // contenu illisible : traité comme une erreur sans message
  }
  if (failure === null) return { tool, args, result: { ok: true, data: payload } };
  const message =
    typeof payload === "object" && payload !== null && typeof (payload as { message?: unknown }).message === "string"
      ? (payload as { message: string }).message
      : "";
  return { tool, args, result: { ok: false, error: { code: failure, message } } };
}
