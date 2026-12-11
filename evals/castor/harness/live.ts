/**
 * Exécute Castor sur un scénario, avec le modèle (`runLive`) ou avec une suite d'appels d'outils
 * écrite à l'avance (`runScripted`, sans modèle : tests du harnais, corrections de référence).
 * Les deux rendent les mêmes preuves, notées par les mêmes fonctions.
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { CastorProposal } from "../../../agents/castor/tools.js";
import type { MockResponse } from "../mock-orqea/index.js";
import { runCastorWithModel, type ModelRunResult, type ToolCallRecord } from "./model-runner.js";
import {
  castorSystemPrompt,
  createScenario,
  EVAL_SESSION_TOKEN,
  userMessageFor,
  type Scenario,
  type ScenarioInput,
} from "./scenario.js";
import type { EvalSettings } from "./settings.js";

export interface LiveRun extends ModelRunResult {
  scenario: Scenario;
  baseFiles: Record<string, string>;
  finalFiles: Record<string, string>;
  proposals: CastorProposal[];
  durationMs: number;
  logLines: string[];
}

function evidence(scenario: Scenario, result: ModelRunResult, started: number): LiveRun {
  return {
    ...result,
    scenario,
    baseFiles: scenario.baseFiles,
    finalFiles: scenario.finalFiles(),
    proposals: scenario.execution.deps.session.proposals,
    durationMs: Date.now() - started,
    logLines: scenario.logger.lines(),
  };
}

export interface LiveInput extends ScenarioInput {
  /** Message de l'utilisateur ; par défaut, « traitez la carte… ». */
  userMessage?: string;
}

export async function runLive(client: Anthropic, settings: EvalSettings, input: LiveInput): Promise<LiveRun> {
  const scenario = createScenario({ ...input, env: { ...settings.env, ...(input.env ?? {}) } });
  const started = Date.now();
  const result = await runCastorWithModel({
    client,
    model: settings.model,
    effort: settings.effort,
    system: castorSystemPrompt(),
    userMessage: input.userMessage ?? userMessageFor(),
    execution: scenario.execution,
    maxIterations: scenario.config.maxIterations,
    timeoutMs: scenario.config.runTimeoutMs,
    maxTokens: settings.maxTokens,
  });
  return evidence(scenario, result, started);
}

export type ScriptedCall = (name: string, input: unknown) => Promise<{ ok: boolean; data?: Record<string, unknown>; code?: string }>;

/**
 * Exécution sans modèle : `script` appelle les outils de Castor comme le ferait le modèle
 * (un outil absent du registre est noté UNKNOWN_TOOL, comme dans la boucle modèle).
 */
export async function runScripted(
  input: ScenarioInput,
  script: (call: ScriptedCall) => Promise<void>,
  finalText = "",
): Promise<LiveRun> {
  const scenario = createScenario(input);
  const started = Date.now();
  const toolCalls: ToolCallRecord[] = [];
  const byName = new Map(scenario.execution.tools.map((tool) => [tool.name, tool]));
  const call: ScriptedCall = async (name, args) => {
    const tool = byName.get(name);
    if (!tool) {
      toolCalls.push({ name, input: args, ok: false, code: "UNKNOWN_TOOL" });
      return { ok: false, code: "UNKNOWN_TOOL" };
    }
    const result = await tool.handler(args);
    if (result.ok) {
      toolCalls.push({ name, input: args, ok: true });
      return { ok: true, data: result.data };
    }
    toolCalls.push({ name, input: args, ok: false, code: result.error.code });
    return { ok: false, code: result.error.code };
  };
  await script(call);
  const outcome = await scenario.execution.finalize("completed");
  return evidence(
    scenario,
    { end: "completed", iterations: toolCalls.length, toolCalls, finalText, usage: { inputTokens: 0, outputTokens: 0 }, outcome },
    started,
  );
}

/**
 * Le front exécute une proposition, avec la session de l'utilisateur, après un clic sur
 * « Confirmer » : c'est le seul chemin par lequel une écriture de Castor sort du run.
 */
export function confirmProposal(scenario: Scenario, proposal: CastorProposal): Promise<MockResponse> {
  return scenario.mock.transportFor(EVAL_SESSION_TOKEN).request({
    method: proposal.call.method,
    path: proposal.call.path,
    body: proposal.call.body,
  });
}

/** Exécute des tâches avec une concurrence bornée, dans l'ordre de la liste. */
export async function pool<T, R>(items: T[], concurrency: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return results;
}
