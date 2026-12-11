// Adaptateur « Orqea Auto » : modèle auto-hébergé d'Orqea (Ollama), par son API compatible
// `POST /v1/chat/completions` (format « chat completions », flux SSE, outils `function`).
// Utilisé quand l'utilisateur n'a pas de clé (règle `resolveAiSource` d'Orqea).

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

export interface OrqeaAutoOptions {
  /** URL interne d'Ollama, ex. `http://ollama:11434`. */
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export function createOrqeaAutoProvider(options: OrqeaAutoOptions): ModelProvider {
  const base = new URL(options.baseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Error("ORQEA_AUTO_URL doit être en http(s).");
  return {
    id: "orqea-auto",
    createSession: (session) => new OrqeaAutoSession(options, session),
  };
}

class OrqeaAutoSession implements ModelSession {
  private readonly messages: ChatMessage[] = [];
  private readonly options: OrqeaAutoOptions;
  private readonly session: SessionOptions;

  constructor(options: OrqeaAutoOptions, session: SessionOptions) {
    this.options = options;
    this.session = session;
    this.messages.push({ role: "system", content: session.system });
    for (const m of session.history) if (m.text.trim()) this.messages.push({ role: m.role, content: m.text });
    this.messages.push({ role: "user", content: session.userMessage });
  }

  next(signal: AbortSignal): ModelTurnStream {
    const post = (s: AbortSignal) => this.post(s);
    let text = "";
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let finish: string | null = null;
    let usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    let model = this.session.model;
    let consumed: Promise<void> | null = null;
    const events: ModelStreamEvent[] = [];

    async function* run(): AsyncGenerator<ModelStreamEvent> {
      const res = await post(signal);
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          let chunk: ChatChunk;
          try {
            chunk = JSON.parse(data) as ChatChunk;
          } catch {
            continue;
          }
          if (chunk.model) model = chunk.model;
          if (chunk.usage) {
            usage = {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
              cacheReadTokens: 0,
            };
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finish = choice.finish_reason;
          const delta = choice.delta ?? {};
          if (typeof delta.content === "string" && delta.content) {
            text += delta.content;
            yield { type: "text", text: delta.content };
          }
          for (const tc of delta.tool_calls ?? []) {
            const index = tc.index ?? calls.size;
            const prev = calls.get(index) ?? { id: "", name: "", args: "" };
            calls.set(index, {
              id: tc.id ?? prev.id,
              name: tc.function?.name ?? prev.name,
              args: prev.args + (tc.function?.arguments ?? ""),
            });
          }
        }
      }
    }

    const consumeAll = () =>
      (consumed ??= (async () => {
        for await (const e of run()) events.push(e);
      })());

    let iterating = false;
    return {
      [Symbol.asyncIterator]: async function* () {
        iterating = true;
        try {
          for await (const e of run()) yield e;
        } catch (err) {
          throw toModelError(err, signal);
        }
        consumed = Promise.resolve();
      },
      final: async (): Promise<ModelTurn> => {
        if (!iterating) {
          try {
            await consumeAll();
          } catch (err) {
            throw toModelError(err, signal);
          }
        }
        await consumed;
        const toolCalls = [...calls.entries()]
          .sort(([a], [b]) => a - b)
          .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, input: parseArgs(c.args) }));
        this.messages.push({
          role: "assistant",
          content: text || null,
          ...(toolCalls.length > 0
            ? {
                tool_calls: toolCalls.map((c) => ({
                  id: c.id,
                  type: "function" as const,
                  function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
                })),
              }
            : {}),
        });
        return { text, toolCalls, stopReason: mapFinish(finish, toolCalls.length), usage, model };
      },
    };
  }

  addToolResults(results: ToolResultForModel[]): void {
    for (const r of results) this.messages.push({ role: "tool", tool_call_id: r.callId, content: r.content });
  }

  private async post(signal: AbortSignal): Promise<Response> {
    // ORQEA_AUTO_URL est la racine du service (Ollama : `http://ollama:11434`), préfixe de chemin conservé.
    const url = `${this.options.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;
    const body = {
      model: this.session.model,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: this.session.maxOutputTokens,
      messages: this.messages,
      ...(this.session.tools.length > 0
        ? {
            tools: this.session.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
          }
        : {}),
    };
    const fetchImpl = this.options.fetch ?? fetch;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs ?? 120_000)]),
      });
    } catch (err) {
      throw toModelError(err, signal);
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      if (res.status === 429) throw new ModelError("rate_limited", "Orqea Auto est saturé.");
      if (res.status === 401 || res.status === 403) throw new ModelError("auth", "Orqea Auto refuse l'accès.");
      if (res.status === 400 || res.status === 404) throw new ModelError("invalid_request", `Orqea Auto a refusé la requête (${res.status}).`);
      throw new ModelError("unavailable", `Orqea Auto indisponible (${res.status}).`);
    }
    return res;
  }
}

interface ChatChunk {
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
}

function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { __invalid_json: true };
  }
}

function mapFinish(reason: string | null, toolCalls: number): StopReason {
  if (toolCalls > 0 && (reason === "tool_calls" || reason === "stop" || reason === null)) return "tool_use";
  switch (reason) {
    case "stop":
      return "end";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    case null:
      return "end";
    default:
      return "other";
  }
}

function toModelError(err: unknown, signal: AbortSignal): Error {
  if (err instanceof ModelError) return err;
  if (signal.aborted) return new ModelError("aborted", "Requête annulée.");
  return new ModelError("unavailable", "Orqea Auto injoignable.");
}
