import { describe, expect, it } from "vitest";
import {
  ModelError,
  createMemoryLogger,
  createScriptedProvider,
  runAgent,
  type AgentEvent,
  type AgentToolset,
  type RunAgentOptions,
  type RunResult,
  type ToolExecutionResult,
  type ToolInvocation,
} from "../src/index.ts";
import { agent, ctx, links } from "./helpers.ts";

function toolset(handler: (call: ToolInvocation) => ToolExecutionResult | Promise<ToolExecutionResult> = () => ok({ items: [] })) {
  const calls: ToolInvocation[] = [];
  const set: AgentToolset & { calls: ToolInvocation[] } = {
    calls,
    specs: [{ name: "list_things", description: "Liste.", inputSchema: { type: "object", properties: {}, additionalProperties: false } }],
    activityLabel: (name) => `utilise ${name}…`,
    execute: async (call) => {
      calls.push(call);
      return handler(call);
    },
  };
  return set;
}

const ok = (data: unknown): ToolExecutionResult => ({ content: JSON.stringify(data), isError: false, outcome: "ok" });

async function collect(options: RunAgentOptions): Promise<{ events: AgentEvent[]; result: RunResult }> {
  const events: AgentEvent[] = [];
  const gen = runAgent(options);
  for (;;) {
    const step = await gen.next();
    if (step.done) return { events, result: step.value };
    events.push(step.value);
  }
}

async function options(provider: ReturnType<typeof createScriptedProvider>, extra: Partial<RunAgentOptions> = {}): Promise<RunAgentOptions> {
  return {
    agent: await agent(),
    ctx: ctx(),
    input: "Quelles sont mes tâches ?",
    toolset: toolset(),
    model: { provider, model: "claude-sonnet-5-5" },
    linkPolicy: links,
    ...extra,
  };
}

const textOf = (events: AgentEvent[]) => events.map((e) => (e.type === "text" ? e.text : "")).join("");

describe("runAgent", () => {
  it("diffuse une réponse simple", async () => {
    const provider = createScriptedProvider([{ text: ["Bon", "jour."] }]);
    const { events, result } = await collect(await options(provider));
    expect(textOf(events)).toBe("Bonjour.");
    expect(result.outcome).toBe("completed");
    expect(result.iterations).toBe(1);
  });

  it("exécute les outils demandés et renvoie leurs résultats au modèle", async () => {
    const tools = toolset(() => ok({ items: [{ title: "Carte" }] }));
    const provider = createScriptedProvider([
      { text: "Je regarde.", toolCalls: [{ name: "list_things", input: {} }] },
      (req) => ({ text: `Vu : ${req.toolResults[0]?.content}` }),
    ]);
    const { events, result } = await collect(await options(provider, { toolset: tools }));
    expect(tools.calls).toHaveLength(1);
    expect(events.filter((e) => e.type === "tool").map((e) => (e.type === "tool" ? e.phase : ""))).toEqual(["start", "end"]);
    expect(textOf(events)).toContain('Vu : {"items":[{"title":"Carte"}]}');
    expect(result).toMatchObject({ outcome: "completed", iterations: 2, toolCalls: 1 });
  });

  it("s'arrête à 8 itérations par défaut et le dit", async () => {
    const provider = createScriptedProvider(() => ({ toolCalls: [{ name: "list_things", input: {} }] }));
    const { events, result } = await collect(await options(provider));
    expect(result.outcome).toBe("max_iterations");
    expect(provider.requests).toHaveLength(8);
    expect(events.some((e) => e.type === "stopped" && e.reason === "max_iterations")).toBe(true);
    expect(textOf(events)).toMatch(/nombre maximal d'étapes/);
  });

  it("respecte maxIterations de l'agent", async () => {
    const provider = createScriptedProvider(() => ({ toolCalls: [{ name: "list_things", input: {} }] }));
    const { result } = await collect(await options(provider, { agent: await agent({ maxIterations: 3 }) }));
    expect(provider.requests).toHaveLength(3);
    expect(result.outcome).toBe("max_iterations");
  });

  it("SEC-16 : s'arrête au plafond de jetons et le dit", async () => {
    const provider = createScriptedProvider(() => ({ toolCalls: [{ name: "list_things", input: {} }], usage: { inputTokens: 60_000 } }));
    const { events, result } = await collect(await options(provider));
    expect(result.outcome).toBe("token_budget");
    expect(provider.requests.length).toBeLessThanOrEqual(3);
    expect(textOf(events)).toMatch(/volume de calcul/);
  });

  it("SEC-16 : s'arrête au plafond de temps et le dit", async () => {
    const provider = createScriptedProvider([{ text: "…", delayMs: 500 }]);
    const { events, result } = await collect(await options(provider, { limits: { maxDurationMs: 50 } }));
    expect(result.outcome).toBe("time_budget");
    expect(textOf(events)).toMatch(/trop de temps/);
  });

  it("dit un refus du modèle", async () => {
    const provider = createScriptedProvider([{ stopReason: "refusal" }]);
    const { events, result } = await collect(await options(provider));
    expect(result.outcome).toBe("refusal");
    expect(events.at(-1)).toMatchObject({ type: "stopped", reason: "refusal" });
  });

  it("n'exécute aucun outil si la sortie est tronquée (entrée possiblement incomplète)", async () => {
    const tools = toolset();
    const provider = createScriptedProvider([{ toolCalls: [{ name: "list_things", input: {} }], stopReason: "max_tokens" }]);
    const { result } = await collect(await options(provider, { toolset: tools }));
    expect(result.outcome).toBe("output_truncated");
    expect(tools.calls).toHaveLength(0);
  });

  it("arrête l'exécution quand le jeton est refusé en cours de route", async () => {
    const tools = toolset(() => ({ content: '{"error":"unauthorized"}', isError: true, outcome: "unauthorized" }));
    const provider = createScriptedProvider(() => ({ toolCalls: [{ name: "list_things", input: {} }] }));
    const { events, result } = await collect(await options(provider, { toolset: tools }));
    expect(result.outcome).toBe("unauthorized");
    expect(provider.requests).toHaveLength(1);
    expect(textOf(events)).toMatch(/session a expiré/);
  });

  it("plafonne les appels d'outils par tour", async () => {
    const tools = toolset();
    const many = Array.from({ length: 12 }, () => ({ name: "list_things", input: {} }));
    const provider = createScriptedProvider([{ toolCalls: many }, { text: "Fini." }]);
    await collect(await options(provider, { toolset: tools }));
    expect(tools.calls).toHaveLength(8);
    const sent = provider.requests[1]!.toolResults;
    expect(sent).toHaveLength(12);
    expect(sent.filter((r) => r.isError && r.content.includes("too_many_calls"))).toHaveLength(4);
  });

  it("s'arrête proprement si l'utilisateur annule", async () => {
    const controller = new AbortController();
    const provider = createScriptedProvider([{ text: "…", delayMs: 1_000 }]);
    setTimeout(() => controller.abort(), 20);
    const { result } = await collect(await options(provider, { signal: controller.signal }));
    expect(result.outcome).toBe("aborted");
  });

  it("transforme une panne du modèle en message clair, sans planter", async () => {
    const provider = createScriptedProvider([{ error: new ModelError("unavailable", "panne") }]);
    const { events, result } = await collect(await options(provider));
    expect(result.outcome).toBe("error");
    expect(events.find((e) => e.type === "error")).toMatchObject({ code: "model_unavailable", retryable: true });
    expect(textOf(events)).toMatch(/momentanément indisponible/);
  });

  it("SEC-10 : filtre images et liens hors Orqea dans la réponse diffusée", async () => {
    const provider = createScriptedProvider([
      { text: ["Voir [la carte](https://orqea.test/boards/1?card=2) et [ce ", "site](https://evil.example/x) ![pixel](https://evil.example/p.png)"] },
    ]);
    const { events } = await collect(await options(provider));
    const text = textOf(events);
    expect(text).toContain("[la carte](https://orqea.test/boards/1?card=2)");
    expect(text).not.toContain("](https://evil.example");
    expect(text).not.toContain("![");
  });

  it("ne met dans le prompt système ni l'identité ni le jeton, seulement date, fuseau et langue", async () => {
    const provider = createScriptedProvider([{ text: "ok" }]);
    await collect(await options(provider, { now: () => new Date("2026-12-10T10:00:00Z") }));
    const system = provider.requests[0]!.options.system;
    expect(system).toContain("Tu es un agent de test.");
    expect(system).toContain("2026-12-10");
    expect(system).toContain("Europe/Paris");
    expect(system).not.toContain("pod_test_token");
    expect(system).not.toContain("alice");
    expect(system).not.toContain("101");
  });

  it("borne l'historique envoyé au modèle", async () => {
    const provider = createScriptedProvider([{ text: "ok" }]);
    const history = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 === 0 ? ("user" as const) : ("assistant" as const), text: `m${i}` }));
    await collect(await options(provider, { history }));
    expect(provider.requests[0]!.options.history).toHaveLength(20);
  });

  it("journalise l'exécution sans contenu ni jeton", async () => {
    const logger = createMemoryLogger();
    const tools = toolset(() => ok({ title: "Carte confidentielle" }));
    const provider = createScriptedProvider([{ toolCalls: [{ name: "list_things", input: {} }] }, { text: "Carte confidentielle." }]);
    await collect(await options(provider, { toolset: tools, logger }));
    const all = logger.lines.join("\n");
    expect(all).toContain("run.end");
    expect(all).not.toContain("confidentielle");
    expect(all).not.toContain("pod_test_token");
    expect(all).not.toContain("Quelles sont mes tâches");
  });
});

describe("relecture de la réponse finale (reviewAnswer)", () => {
  it("reçoit le texte du modèle et les résultats d'outils, et peut ajouter un avertissement filtré", async () => {
    const seen: unknown[] = [];
    const reviewed = await agent({
      reviewAnswer: (answer) => {
        seen.push(answer);
        return { issues: ["number_not_in_tools"], append: "Vérifiez le chiffre 42 : voir https://ailleurs.example/x ![img](https://ailleurs.example/i.png)" };
      },
    });
    const tools = toolset(() => ok({ total: 3 }));
    const provider = createScriptedProvider([{ toolCalls: [{ name: "list_things", input: {} }] }, { text: "Vous avez 42 cartes." }]);
    const { events, result } = await collect(await options(provider, { agent: reviewed, toolset: tools }));
    expect(seen).toEqual([
      {
        text: "Vous avez 42 cartes.",
        toolResults: [{ name: "list_things", content: '{"total":3}', isError: false }],
        locale: "fr",
        input: "Quelles sont mes tâches ?",
        publicOrigin: "https://orqea.test",
      },
    ]);
    expect(events).toContainEqual({ type: "review", issues: ["number_not_in_tools"] });
    const all = textOf(events);
    expect(all.startsWith("Vous avez 42 cartes.\n\nVérifiez le chiffre 42")).toBe(true);
    expect(all).not.toMatch(/\]\(https:\/\/ailleurs|!\[img\]/);
    expect(result.text).toBe(all);
    expect(result.outcome).toBe("completed");
  });

  it("n'est pas appelée quand l'exécution s'arrête avant la fin", async () => {
    let called = false;
    const reviewed = await agent({ maxIterations: 1, reviewAnswer: () => ((called = true), {}) });
    const provider = createScriptedProvider(() => ({ toolCalls: [{ name: "list_things", input: {} }] }));
    const { result } = await collect(await options(provider, { agent: reviewed }));
    expect(result.outcome).toBe("max_iterations");
    expect(called).toBe(false);
  });

  it("une relecture qui échoue ne casse pas la réponse", async () => {
    const logger = createMemoryLogger();
    const reviewed = await agent({
      reviewAnswer: () => {
        throw new Error("boom");
      },
    });
    const provider = createScriptedProvider([{ text: "Bonjour." }]);
    const { events, result } = await collect(await options(provider, { agent: reviewed, logger }));
    expect(textOf(events)).toBe("Bonjour.");
    expect(result.outcome).toBe("completed");
    expect(logger.lines.some((l) => l.includes("run.review_failed"))).toBe(true);
  });
});
