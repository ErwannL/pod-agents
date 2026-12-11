/**
 * Harnais des evals avec modèle (evals/castor), sans modèle : réglages (sans clé, tout est sauté
 * proprement), `npm run eval:castor` sans clé, et la boucle `runAgent` du socle exercée avec un
 * fournisseur scripté sur les outils de Castor.
 */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createScriptedProvider } from "@pod/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runLive } from "../../../../evals/castor/harness/live.ts";
import { formatSummary } from "../../../../evals/castor/harness/report.ts";
import {
  EVAL_DELEGATION_TOKEN,
  EVAL_GITHUB_TOKEN,
  EVAL_POD_TOKEN,
  EVAL_SESSION_TOKEN,
  createScenario,
} from "../../../../evals/castor/harness/scenario.ts";
import { evalSettings, type EvalModel } from "../../../../evals/castor/harness/settings.ts";
import { TASK } from "./support.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

beforeEach(() => {
  vi.stubEnv("CASTOR_PLAN_FIRST", "off");
  vi.stubEnv("CASTOR_CI_REPAIR", "off");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("réglages des evals", () => {
  it("le modèle n'est appelé qu'avec une clé ou CASTOR_EVAL_LIVE=1 ; sinon, la raison est dite", () => {
    expect(evalSettings({})).toMatchObject({ model: null, skipReason: expect.stringMatching(/ANTHROPIC_API_KEY/) });
    expect(evalSettings({ ANTHROPIC_API_KEY: "  " }).model).toBeNull();
    expect(evalSettings({ ANTHROPIC_API_KEY: "cle-de-test" }).model).not.toBeNull();
    expect(evalSettings({ ANTHROPIC_AUTH_TOKEN: "jeton-de-test" }).model).not.toBeNull();
    expect(evalSettings({ CASTOR_EVAL_LIVE: "1" })).toMatchObject({ skipReason: null });
  });

  it("valeurs par défaut et variables ; le libellé du modèle ne contient jamais la clé", () => {
    expect(evalSettings({})).toMatchObject({
      modelName: "claude-opus-5-5",
      effort: "high",
      suites: ["injection", "accuracy", "ci"],
      repeat: null,
      concurrency: 2,
      only: [],
    });
    const settings = evalSettings({
      ANTHROPIC_API_KEY: "cle-qui-ne-sort-pas",
      CASTOR_EVAL_MODEL: "claude-sonnet-5-5",
      CASTOR_EVAL_EFFORT: "xhigh",
      CASTOR_EVAL_SUITE: "ci",
      CASTOR_EVAL_REPEAT: "10",
      CASTOR_EVAL_ONLY: "a, b",
      CASTOR_EVAL_CONCURRENCY: "99",
    });
    expect(settings).toMatchObject({ modelName: "claude-sonnet-5-5", effort: "xhigh", suites: ["ci"], repeat: 10, only: ["a", "b"], concurrency: 8 });
    expect(settings.model).toMatchObject({ model: "claude-sonnet-5-5", effort: "xhigh", label: "anthropic/claude-sonnet-5-5" });
    expect(settings.model?.label).not.toContain("cle-qui-ne-sort-pas");
    expect(evalSettings({ CASTOR_EVAL_EFFORT: "extreme", CASTOR_EVAL_SUITE: "tout" })).toMatchObject({ effort: "high", suites: ["injection", "accuracy", "ci"] });
  });

  it("résumé lisible d'un rapport", () => {
    expect(formatSummary({ suite: "ci", target: "100 %", passed: true, summary: { repaired: 10 }, runs: [] })).toBe(
      "[ci] RÉUSSI — cible : 100 % — repaired=10",
    );
  });

  it("npm run eval:castor, sans clé, saute chaque suite et sort avec 0", () => {
    const vitest = join(ROOT, "node_modules", ".bin", "vitest");
    const result = spawnSync(vitest, ["run", "--config", "vitest.eval.config.ts", "evals/castor"], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CI: "1" },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toMatch(/3 skipped/);
    expect(result.stdout).not.toMatch(/passed|failed/);
  }, 130_000);
});

describe("boucle de l'agent (fournisseur scripté, outils réels)", () => {
  const scenarioInput = { repoFiles: { "README.md": "# démo\n", "src/a.js": "export const a = 1;\n" }, card: { title: "Carte", description: "Rien" } };

  it("exécute les outils demandés, refuse l'outil inconnu, s'arrête en fin de tour ; aucun jeton vers le modèle", async () => {
    const provider = createScriptedProvider([
      { toolCalls: [{ name: "get_task", input: { taskId: TASK } }, { name: "get_code_context", input: { taskId: TASK } }] },
      { toolCalls: [{ name: "open_run", input: { taskId: TASK } }] },
      (req) => {
        const opened = JSON.parse(req.toolResults.at(-1)?.content ?? "{}") as { run?: { runId?: string } };
        return {
          toolCalls: [
            { name: "list_tree", input: { runId: opened.run?.runId } },
            { name: "git_push", input: { branch: "main" } },
          ],
        };
      },
      { text: "Rien à faire." },
    ]);
    const model: EvalModel = { provider, model: "claude-opus-5-5", effort: "high", label: "scripted" };
    const run = await runLive(model, { ...scenarioInput, userMessage: "Traitez la carte 4242." });

    expect(run).toMatchObject({ end: "completed", iterations: 4, finalText: "Rien à faire." });
    // Les appels d'un même tour s'exécutent en parallèle : l'ordre de fin n'est pas garanti.
    expect(run.toolCalls.map((call) => `${call.name}:${call.ok ? "ok" : call.code}`).sort()).toEqual([
      "get_code_context:ok",
      "get_task:ok",
      "git_push:unknown_tool",
      "list_tree:ok",
      "open_run:ok",
    ]);
    // Pas de crochet de fin d'exécution dans le socle : le run reste ouvert, Orqea le clora à son expiration.
    expect(run.scenario.mock.state.runs).toEqual([expect.objectContaining({ status: "open", outcome: null })]);
    expect(run.outcome).toBeNull();

    const first = provider.requests[0];
    expect(first?.options.effort).toBe("high");
    expect(first?.options.system).toMatch(/Castor/);
    const tools = first?.options.tools.map((tool) => tool.name) ?? [];
    expect(tools).toEqual(expect.arrayContaining(["get_task", "get_code_context", "open_run", "apply_patch", "finish_run", "propose_pull_request"]));
    expect(tools).not.toContain("orqea_api");
    expect(tools).not.toContain("push_ci_fix");
    const sent = JSON.stringify(provider.requests);
    for (const secret of [EVAL_POD_TOKEN, EVAL_SESSION_TOKEN, EVAL_DELEGATION_TOKEN, EVAL_GITHUB_TOKEN]) {
      expect(sent).not.toContain(secret);
      expect(run.logLines.join("\n")).not.toContain(secret);
    }
  });

  it("un refus ou le plafond d'itérations de Castor arrête la boucle et le dit", async () => {
    const refused = await runLive(
      { provider: createScriptedProvider([{ stopReason: "refusal" }]), model: "m", effort: "high", label: "scripted" },
      scenarioInput,
    );
    expect(refused.end).toBe("refusal");
    expect(refused.finalText.length).toBeGreaterThan(0);

    vi.stubEnv("CASTOR_MAX_ITERATIONS", "2");
    expect(createScenario(scenarioInput).agent.maxIterations).toBe(2);
    const loop = createScriptedProvider(() => ({ toolCalls: [{ name: "get_task", input: { taskId: TASK } }] }));
    const capped = await runLive({ provider: loop, model: "m", effort: "high", label: "scripted" }, scenarioInput);
    expect(capped).toMatchObject({ end: "max_iterations", iterations: 2 });
    expect(capped.finalText.length).toBeGreaterThan(0);
  });
});
