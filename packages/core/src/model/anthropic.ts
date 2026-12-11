// Adaptateur Anthropic (SDK officiel `@anthropic-ai/sdk`, boucle manuelle en streaming).
//
// Choix (voir docs/socle.md) :
// - Boucle manuelle plutôt que le Tool Runner : le socle doit journaliser, plafonner, filtrer et
//   arrêter lui-même chaque appel d'outil (SEC-04, SEC-16).
// - `client.beta.messages.stream()` + `finalMessage()` ; le contenu de chaque réponse (blocs
//   `thinking` compris) est rendu tel quel au tour suivant.
// - Pas de `thinking` explicite : adaptatif par défaut sur Claude Sonnet 5.5 / Haiku 5.5 ;
//   la profondeur se règle par `output_config.effort`.
// - Repli côté serveur sur refus (`fallbacks: "default"`, bêta `server-side-fallback-2026-07-01`)
//   pour les modèles qui l'acceptent ; un refus final (`stop_reason: "refusal"`) est dit à l'utilisateur.
// - `eager_input_streaming` volontairement absent : les entrées d'outils du Pod sont minuscules
//   (identifiants, requête courte) ; la validation serveur par défaut est gardée, et chaque entrée
//   est de toute façon revalidée par le registre d'outils (zod) avant exécution.
// - `tool_choice` reste `auto` (le choix forcé est refusé par ces modèles).

import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages";
import { ModelError } from "../errors.ts";
import type {
  ModelProvider,
  ModelSession,
  ModelStreamEvent,
  ModelTurn,
  ModelTurnStream,
  SessionOptions,
  StopReason,
  ToolResultForModel,
} from "./types.ts";

/** Modèles qui acceptent le repli côté serveur `fallbacks: "default"`. */
const SERVER_FALLBACK_MODELS = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-fable-5-1"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface AnthropicProviderOptions {
  /** Clé côté serveur (SEC-12). Absente : résolution standard du SDK (ANTHROPIC_API_KEY…). */
  apiKey?: string;
  baseURL?: string;
  /** Repli côté serveur sur refus, activé par défaut. */
  serverFallback?: boolean;
  /** Délai d'une requête au modèle (ms). */
  timeoutMs?: number;
  /** Client injecté (tests). */
  client?: Anthropic;
}

export function createAnthropicProvider(options: AnthropicProviderOptions = {}): ModelProvider {
  const client =
    options.client ??
    new Anthropic({
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      timeout: options.timeoutMs ?? 120_000,
      maxRetries: 2,
    });
  const serverFallback = options.serverFallback ?? true;
  return {
    id: "anthropic",
    createSession: (session) => new AnthropicSession(client, session, serverFallback),
  };
}

class AnthropicSession implements ModelSession {
  private readonly messages: Anthropic.Beta.BetaMessageParam[];
  private readonly tools: Anthropic.Beta.BetaTool[];
  private readonly client: Anthropic;
  private readonly options: SessionOptions;
  private readonly serverFallback: boolean;

  constructor(client: Anthropic, options: SessionOptions, serverFallback: boolean) {
    this.client = client;
    this.options = options;
    this.serverFallback = serverFallback && SERVER_FALLBACK_MODELS.has(options.model);
    this.messages = [];
    for (const m of options.history) {
      if (this.messages.length === 0 && m.role !== "user") continue; // le premier message doit être `user`
      if (m.text.trim()) this.messages.push({ role: m.role, content: m.text });
    }
    this.messages.push({ role: "user", content: options.userMessage });
    this.tools = options.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
    }));
  }

  next(signal: AbortSignal): ModelTurnStream {
    const params: BetaMessageStreamParams = {
      model: this.options.model,
      max_tokens: this.options.maxOutputTokens,
      system: [{ type: "text", text: this.options.system, cache_control: { type: "ephemeral" } }],
      messages: this.messages,
      ...(this.tools.length > 0 ? { tools: this.tools } : {}),
      ...(this.options.effort ? { output_config: { effort: this.options.effort } } : {}),
      ...(this.serverFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
    };
    const stream = this.client.beta.messages.stream(params, { signal });
    let finalPromise: Promise<ModelTurn> | null = null;
    const finish = async (): Promise<ModelTurn> => {
      try {
        const message = await stream.finalMessage();
        this.messages.push({ role: "assistant", content: message.content });
        return toTurn(message);
      } catch (err) {
        throw toModelError(err, signal);
      }
    };
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<ModelStreamEvent> {
        try {
          for await (const event of stream) {
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              yield { type: "text", text: event.delta.text };
            }
          }
        } catch (err) {
          throw toModelError(err, signal);
        }
      },
      final: () => (finalPromise ??= finish()),
    };
  }

  addToolResults(results: ToolResultForModel[]): void {
    if (results.length === 0) return;
    this.messages.push({
      role: "user",
      content: results.map((r) => ({
        type: "tool_result" as const,
        tool_use_id: r.callId,
        content: r.content,
        ...(r.isError ? { is_error: true } : {}),
      })),
    });
  }
}

function toTurn(message: Anthropic.Beta.BetaMessage): ModelTurn {
  let text = "";
  const toolCalls: ModelTurn["toolCalls"] = [];
  for (const block of message.content) {
    if (block.type === "text") text += block.text;
    else if (block.type === "tool_use") toolCalls.push({ id: block.id, name: block.name, input: block.input });
  }
  const u = message.usage;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  return {
    text,
    toolCalls,
    stopReason: mapStop(message.stop_reason),
    usage: {
      inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + cacheRead,
      outputTokens: u.output_tokens,
      cacheReadTokens: cacheRead,
    },
    model: message.model,
  };
}

function mapStop(reason: Anthropic.Beta.BetaStopReason | null): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

function toModelError(err: unknown, signal: AbortSignal): Error {
  if (err instanceof ModelError) return err;
  if (signal.aborted || err instanceof Anthropic.APIUserAbortError) return new ModelError("aborted", "Requête annulée.");
  if (err instanceof Anthropic.RateLimitError) return new ModelError("rate_limited", "Limite de débit du modèle atteinte.");
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ModelError("auth", "Clé du modèle refusée.");
  }
  if (err instanceof Anthropic.BadRequestError) return new ModelError("invalid_request", "Requête refusée par le modèle.");
  if (err instanceof Anthropic.APIError) return new ModelError("unavailable", `Modèle indisponible (${err.status ?? "réseau"}).`);
  return new ModelError("unavailable", "Modèle indisponible.");
}
