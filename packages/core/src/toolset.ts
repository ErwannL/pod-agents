// Contrat entre la boucle (`runAgent`) et la bibliothèque d'outils (`@pod/tools`).
// La boucle ne connaît que des specs (nom, description, schéma) et un exécuteur ; le registre
// d'outils valide l'entrée, applique les garde-fous et journalise.

import type { UserContext } from "./context.ts";
import type { Logger } from "./logger.ts";
import type { ToolSpec } from "./model/types.ts";

export interface ToolInvocation {
  callId: string;
  name: string;
  input: unknown;
}

export type ToolOutcome =
  | "ok"
  | "not_found"
  | "invalid_input"
  | "unknown_tool"
  | "denied"
  | "unavailable"
  | "unauthorized"
  | "timeout"
  | "error";

export interface ToolExecutionResult {
  /** JSON mis aux limites, prêt pour le modèle. */
  content: string;
  isError: boolean;
  outcome: ToolOutcome;
  items?: number;
  truncated?: boolean;
  /** Proposition produite par un outil `propose_*` (format `@pod/proposals`), à montrer à l'utilisateur. */
  proposal?: unknown;
}

export interface ToolExecutionEnv {
  ctx: UserContext;
  signal: AbortSignal;
  logger: Logger;
  timeoutMs: number;
}

export interface AgentToolset {
  readonly specs: readonly ToolSpec[];
  /** Libellé court pour l'indicateur d'activité (« Kéa consulte vos tâches… »). */
  activityLabel(name: string, locale: string): string;
  execute(call: ToolInvocation, env: ToolExecutionEnv): Promise<ToolExecutionResult>;
}
