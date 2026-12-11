// Abstraction du fournisseur de modèle.
//
// Une `ModelSession` garde la transcription dans le format NATIF du fournisseur (pour Anthropic :
// les blocs `thinking` sont renvoyés tels quels d'une itération à l'autre, comme l'exige l'API) ;
// la boucle `runAgent` ne manipule que des tours neutres (`ModelTurn`).

/** Description d'un outil pour le modèle : nom, description, schéma JSON. Jamais de handler. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  text: string;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export type StopReason = "end" | "tool_use" | "max_tokens" | "refusal" | "other";

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface ModelTurn {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
  usage: ModelUsage;
  /** Modèle qui a réellement servi le tour (repli côté serveur compris). */
  model: string;
}

export type ModelStreamEvent = { type: "text"; text: string };

export interface ModelTurnStream extends AsyncIterable<ModelStreamEvent> {
  /** Le tour complet, une fois le flux consommé (ou consommé pour vous). */
  final(): Promise<ModelTurn>;
}

export interface ToolResultForModel {
  callId: string;
  /** JSON déjà mis aux limites par les garde-fous. */
  content: string;
  isError: boolean;
}

export interface ModelSession {
  /** Envoie la transcription courante et diffuse la réponse. Un seul tour à la fois. */
  next(signal: AbortSignal): ModelTurnStream;
  /** Ajoute les résultats d'outils du dernier tour (tous dans un seul message). */
  addToolResults(results: ToolResultForModel[]): void;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface SessionOptions {
  model: string;
  system: string;
  history: HistoryMessage[];
  userMessage: string;
  tools: ToolSpec[];
  /** Plafond de jetons de sortie par appel. */
  maxOutputTokens: number;
  effort?: Effort;
}

export interface ModelProvider {
  /** `anthropic` ou `orqea-auto`. */
  readonly id: string;
  createSession(options: SessionOptions): ModelSession;
}
