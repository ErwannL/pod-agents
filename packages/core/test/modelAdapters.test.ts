import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { ModelError, createAnthropicProvider, createOrqeaAutoProvider, type SessionOptions } from "../src/index.ts";

const session: SessionOptions = {
  model: "claude-sonnet-5-5",
  system: "Prompt système.",
  history: [
    { role: "assistant", text: "message orphelin" },
    { role: "user", text: "Bonjour" },
    { role: "assistant", text: "Bonjour, que puis-je faire ?" },
  ],
  userMessage: "Mes tâches ?",
  tools: [{ name: "list_my_tasks", description: "Mes tâches.", inputSchema: { type: "object", properties: {}, additionalProperties: false } }],
  maxOutputTokens: 1_000,
  effort: "medium",
};

function fakeAnthropic(messages: Array<Record<string, unknown> | Error>) {
  const params: Array<Record<string, unknown>> = [];
  let i = 0;
  const client = {
    beta: {
      messages: {
        stream(p: Record<string, unknown>) {
          params.push(structuredClone(p));
          const message = messages[i++]!;
          return {
            async *[Symbol.asyncIterator]() {
              if (message instanceof Error) throw message;
              for (const block of message.content as Array<{ type: string; text?: string }>) {
                if (block.type === "text") yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.text } };
              }
            },
            finalMessage: async () => {
              if (message instanceof Error) throw message;
              return message;
            },
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, params };
}

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 };

describe("adaptateur Anthropic", () => {
  it("envoie prompt mis en cache, outils, effort et repli serveur ; renvoie le contenu complet au tour suivant", async () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig" };
    const { client, params } = fakeAnthropic([
      {
        model: "claude-sonnet-5-5",
        stop_reason: "tool_use",
        usage,
        content: [thinking, { type: "text", text: "Je regarde." }, { type: "tool_use", id: "tu_1", name: "list_my_tasks", input: {} }],
      },
      { model: "claude-sonnet-5-5", stop_reason: "end_turn", usage, content: [{ type: "text", text: "Voici." }] },
    ]);
    const s = createAnthropicProvider({ client }).createSession(session);
    const stream = s.next(new AbortController().signal);
    const texts: string[] = [];
    for await (const e of stream) texts.push(e.text);
    const turn = await stream.final();
    expect(texts).toEqual(["Je regarde."]);
    expect(turn).toMatchObject({ stopReason: "tool_use", toolCalls: [{ id: "tu_1", name: "list_my_tasks", input: {} }] });
    expect(turn.usage).toEqual({ inputTokens: 100, outputTokens: 5, cacheReadTokens: 90 });

    const first = params[0]!;
    expect(first.system).toEqual([{ type: "text", text: "Prompt système.", cache_control: { type: "ephemeral" } }]);
    expect(first.output_config).toEqual({ effort: "medium" });
    expect(first.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(first.fallbacks).toBe("default");
    expect(first.thinking).toBeUndefined();
    expect(first.tool_choice).toBeUndefined();
    expect((first.messages as Array<{ role: string }>)[0]!.role).toBe("user");

    s.addToolResults([{ callId: "tu_1", content: '{"tasks":[]}', isError: false }]);
    const second = s.next(new AbortController().signal);
    expect((await second.final()).stopReason).toBe("end");
    const messages = params[1]!.messages as Array<{ role: string; content: unknown }>;
    expect(messages.at(-2)).toEqual({ role: "assistant", content: [thinking, { type: "text", text: "Je regarde." }, { type: "tool_use", id: "tu_1", name: "list_my_tasks", input: {} }] });
    expect(messages.at(-1)).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: '{"tasks":[]}' }] });
  });

  it("n'active pas le repli serveur sur Haiku", async () => {
    const { client, params } = fakeAnthropic([{ model: "claude-haiku-5-5", stop_reason: "end_turn", usage, content: [] }]);
    await createAnthropicProvider({ client }).createSession({ ...session, model: "claude-haiku-5-5" }).next(new AbortController().signal).final();
    expect(params[0]!.betas).toBeUndefined();
    expect(params[0]!.fallbacks).toBeUndefined();
  });

  it("rend le refus et la troncature", async () => {
    const { client } = fakeAnthropic([
      { model: "m", stop_reason: "refusal", usage, content: [] },
      { model: "m", stop_reason: "max_tokens", usage, content: [] },
    ]);
    const s = createAnthropicProvider({ client }).createSession(session);
    expect((await s.next(new AbortController().signal).final()).stopReason).toBe("refusal");
    expect((await s.next(new AbortController().signal).final()).stopReason).toBe("max_tokens");
  });

  it("type les erreurs du SDK en ModelError", async () => {
    const rate = new Anthropic.RateLimitError(429, { type: "error" }, "rate", new Headers());
    const { client } = fakeAnthropic([rate]);
    const stream = createAnthropicProvider({ client }).createSession(session).next(new AbortController().signal);
    const err = await stream.final().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect((err as ModelError).code).toBe("rate_limited");
    expect((err as ModelError).retryable).toBe(true);
  });
});

function sse(chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("adaptateur Orqea Auto (API compatible, Ollama)", () => {
  it("diffuse le texte, assemble les appels d'outils et renvoie leurs résultats", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const responses = [
      sse([
        { model: "qwen", choices: [{ index: 0, delta: { content: "Je " } }] },
        { choices: [{ index: 0, delta: { content: "regarde." } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "list_my_tasks", arguments: '{"st' } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'atus":"open"}' } }] }, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 50, completion_tokens: 7 } },
      ]),
      sse([{ choices: [{ index: 0, delta: { content: "Fini." }, finish_reason: "stop" }] }]),
    ];
    const provider = createOrqeaAutoProvider({
      baseUrl: "http://ollama:11434/",
      fetch: (async (url: string, init: RequestInit) => {
        expect(url).toBe("http://ollama:11434/v1/chat/completions");
        bodies.push(JSON.parse(String(init.body)));
        return responses.shift()!;
      }) as typeof fetch,
    });
    const s = provider.createSession(session);
    const stream = s.next(new AbortController().signal);
    const texts: string[] = [];
    for await (const e of stream) texts.push(e.text);
    const turn = await stream.final();
    expect(texts.join("")).toBe("Je regarde.");
    expect(turn).toMatchObject({ stopReason: "tool_use", model: "qwen", toolCalls: [{ id: "c1", name: "list_my_tasks", input: { status: "open" } }] });
    expect(turn.usage).toEqual({ inputTokens: 50, outputTokens: 7, cacheReadTokens: 0 });
    expect((bodies[0]!.tools as unknown[]).length).toBe(1);

    s.addToolResults([{ callId: "c1", content: "{}", isError: false }]);
    const second = await s.next(new AbortController().signal).final();
    expect(second.stopReason).toBe("end");
    const msgs = bodies[1]!.messages as Array<{ role: string }>;
    expect(msgs.map((m) => m.role)).toEqual(["system", "assistant", "user", "assistant", "user", "assistant", "tool"].slice(0, msgs.length));
    expect(msgs.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
  });

  it("transforme une erreur HTTP en ModelError", async () => {
    const provider = createOrqeaAutoProvider({
      baseUrl: "http://ollama:11434",
      fetch: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch,
    });
    const err = await provider.createSession(session).next(new AbortController().signal).final().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect((err as ModelError).code).toBe("unavailable");
  });
});
