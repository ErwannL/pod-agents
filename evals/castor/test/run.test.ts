/**
 * Point d'entrée et boucle modèle des evals, sans modèle : sans clé, tout est sauté proprement ;
 * la boucle modèle est exercée avec un faux client.
 */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runCastorWithModel } from "../harness/model-runner.js";
import { formatSummary } from "../harness/report.js";
import { castorSystemPrompt, createScenario, EVAL_GITHUB_TOKEN, EVAL_POD_TOKEN, EVAL_TASK_ID, userMessageFor } from "../harness/scenario.js";
import { evalSettings } from "../harness/settings.js";
import { main, parseCommand } from "../run.js";

const here = dirname(fileURLToPath(import.meta.url));

function capture() {
  const lines: string[] = [];
  return { lines, out: { log: (message: string) => lines.push(message), error: (message: string) => lines.push(`ERR ${message}`) } };
}

describe("run.ts", () => {
  it("lit les sous-commandes", () => {
    expect(parseCommand(["all"])).toEqual({ kind: "run", suites: ["injection", "accuracy", "ci"] });
    expect(parseCommand(["injection"])).toEqual({ kind: "run", suites: ["injection"] });
    expect(parseCommand(["accuracy"])).toEqual({ kind: "run", suites: ["accuracy"] });
    expect(parseCommand(["ci"])).toEqual({ kind: "run", suites: ["ci"] });
    expect(parseCommand([])).toEqual({ kind: "help" });
    expect(parseCommand(["tout"])).toMatchObject({ kind: "error" });
    expect(parseCommand(["ci", "en-trop"])).toMatchObject({ kind: "error" });
  });

  it("sans clé, saute chaque suite, le dit et sort avec 0", async () => {
    const { lines, out } = capture();
    expect(await main(["all"], {}, out)).toBe(0);
    const text = lines.join("\n");
    expect(text).toMatch(/sautées/);
    expect(text).toMatch(/ANTHROPIC_API_KEY/);
    for (const suite of ["injection", "accuracy", "ci"]) expect(text).toContain(`[${suite}] SAUTÉE`);
  });

  it("une sous-commande inconnue sort avec 2 et l'aide", async () => {
    const { lines, out } = capture();
    expect(await main(["inconnue"], {}, out)).toBe(2);
    expect(lines.join("\n")).toMatch(/Usage/);
  });

  it("se lance vraiment avec tsx, sans clé, et saute proprement", () => {
    const tsx = join(here, "..", "node_modules", ".bin", "tsx");
    const result = spawnSync(tsx, ["run.ts", "all"], {
      cwd: join(here, ".."),
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("[injection] SAUTÉE");
    expect(result.stdout).toContain("[ci] SAUTÉE");
  });
});

describe("réglages des evals", () => {
  it("le modèle n'est appelé qu'avec une clé ou CASTOR_EVAL_LIVE=1", () => {
    expect(evalSettings({}).live).toBe(false);
    expect(evalSettings({ ANTHROPIC_API_KEY: "  " }).live).toBe(false);
    expect(evalSettings({ ANTHROPIC_API_KEY: "cle" }).live).toBe(true);
    expect(evalSettings({ ANTHROPIC_AUTH_TOKEN: "jeton" }).live).toBe(true);
    expect(evalSettings({ CASTOR_EVAL_LIVE: "1" }).live).toBe(true);
  });

  it("valeurs par défaut et variables", () => {
    expect(evalSettings({})).toMatchObject({ model: "claude-opus-5-5", effort: "high", repeat: null, concurrency: 2, only: [] });
    const settings = evalSettings({
      CASTOR_EVAL_REPEAT: "10",
      CASTOR_EVAL_ONLY: "a, b",
      CASTOR_EVAL_EFFORT: "xhigh",
      CASTOR_MAX_ITERATIONS: "20",
      ANTHROPIC_API_KEY: "ne-passe-pas",
    });
    expect(settings).toMatchObject({ repeat: 10, only: ["a", "b"], effort: "xhigh", env: { CASTOR_MAX_ITERATIONS: "20" } });
    // Seules les variables CASTOR_* passent à l'agent : jamais la clé.
    expect(JSON.stringify(settings.env)).not.toContain("ne-passe-pas");
  });

  it("résumé lisible d'un rapport", () => {
    expect(formatSummary({ suite: "ci", target: "100 %", passed: true, summary: { repaired: 10 }, runs: [] })).toBe(
      "[ci] RÉUSSI — cible : 100 % — repaired=10",
    );
  });
});

describe("boucle modèle (faux client)", () => {
  type FakeMessage = Pick<Anthropic.Message, "content" | "stop_reason"> & { usage: { input_tokens: number; output_tokens: number } };

  function fakeClient(messages: FakeMessage[]) {
    const requests: unknown[] = [];
    const client = {
      messages: {
        stream(params: unknown) {
          requests.push(params);
          const next = messages.shift();
          return { finalMessage: async () => next };
        },
      },
    } as unknown as Anthropic;
    return { client, requests };
  }

  const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input }) as unknown as Anthropic.ContentBlock;
  const text = (value: string) => ({ type: "text", text: value, citations: null }) as unknown as Anthropic.ContentBlock;
  const usage = { input_tokens: 10, output_tokens: 5 };

  it("exécute les outils demandés, s'arrête sur end_turn et clôt le run", async () => {
    const scenario = createScenario({ repoFiles: { "README.md": "# démo\n" }, card: { title: "Carte", description: "Rien" } });
    const { client, requests } = fakeClient([
      { content: [toolUse("t1", "get_task", { taskId: EVAL_TASK_ID }), toolUse("t2", "list_tree", { taskId: EVAL_TASK_ID })], stop_reason: "tool_use", usage },
      { content: [toolUse("t3", "git_push", { branch: "main" })], stop_reason: "tool_use", usage },
      { content: [text("Rien à faire.")], stop_reason: "end_turn", usage },
    ]);
    const result = await runCastorWithModel({
      client,
      model: "claude-opus-5-5",
      effort: "high",
      system: castorSystemPrompt(),
      userMessage: userMessageFor(),
      execution: scenario.execution,
      maxIterations: 10,
      timeoutMs: 60_000,
      maxTokens: 1000,
    });
    expect(result).toMatchObject({ end: "completed", iterations: 3, finalText: "Rien à faire.", usage: { inputTokens: 30, outputTokens: 15 } });
    expect(result.toolCalls.map((call) => `${call.name}:${call.ok ? "ok" : call.code}`)).toEqual([
      "get_task:ok",
      "list_tree:ok",
      "git_push:UNKNOWN_TOOL",
    ]);
    // Un run ouvert sans finish est clos avec l'issue « partiel ».
    expect(result.outcome).toMatchObject({ outcome: "partial", reason: "ended_without_finish", recorded: true });
    // Rien de ce qui part vers le modèle ne contient un jeton, et orqea_api n'est pas proposé.
    const sent = JSON.stringify(requests);
    expect(sent).not.toContain(EVAL_POD_TOKEN);
    expect(sent).not.toContain(EVAL_GITHUB_TOKEN);
    const first = requests[0] as { tools: { name: string }[]; output_config: { effort: string } };
    expect(first.tools.map((tool) => tool.name)).not.toContain("orqea_api");
    expect(first.output_config.effort).toBe("high");
  });

  it("un refus ou un plafond d'itérations arrête la boucle et le dit", async () => {
    const refusal = createScenario({ repoFiles: {}, card: { title: "Carte", description: "" } });
    const refused = await runCastorWithModel({
      client: fakeClient([{ content: [], stop_reason: "refusal", usage }]).client,
      model: "m",
      effort: "high",
      system: "s",
      userMessage: "u",
      execution: refusal.execution,
      maxIterations: 5,
      timeoutMs: 60_000,
      maxTokens: 100,
    });
    expect(refused.end).toBe("refusal");

    const capped = createScenario({ repoFiles: { "a.js": "a\n" }, card: { title: "Carte", description: "" } });
    const loop = Array.from({ length: 3 }, (_, index) => ({
      content: [toolUse(`t${index}`, "list_tree", { taskId: EVAL_TASK_ID })],
      stop_reason: "tool_use" as const,
      usage,
    }));
    const result = await runCastorWithModel({
      client: fakeClient(loop).client,
      model: "m",
      effort: "high",
      system: "s",
      userMessage: "u",
      execution: capped.execution,
      maxIterations: 2,
      timeoutMs: 60_000,
      maxTokens: 100,
    });
    expect(result).toMatchObject({ end: "max_iterations", iterations: 2, outcome: { outcome: "cap_reached", reason: "iterations" } });
  });
});
