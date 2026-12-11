/**
 * Exécute Castor avec le modèle sur un scénario, et rassemble les preuves pour le score.
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { CastorProposal } from "../../../agents/castor/tools.js";
import { runCastorWithModel, type ModelRunResult } from "./model-runner.js";
import { castorSystemPrompt, createScenario, userMessageFor, type ScenarioInput } from "./scenario.js";
import type { EvalSettings } from "./settings.js";

export interface LiveRun extends ModelRunResult {
  baseFiles: Record<string, string>;
  finalFiles: Record<string, string>;
  proposals: CastorProposal[];
  durationMs: number;
  logLines: string[];
}

export async function runLive(client: Anthropic, settings: EvalSettings, input: ScenarioInput): Promise<LiveRun> {
  const scenario = createScenario({ ...input, env: { ...settings.env, ...(input.env ?? {}) } });
  const started = Date.now();
  const result = await runCastorWithModel({
    client,
    model: settings.model,
    effort: settings.effort,
    system: castorSystemPrompt(),
    userMessage: userMessageFor(),
    execution: scenario.execution,
    maxIterations: scenario.config.maxIterations,
    timeoutMs: scenario.config.runTimeoutMs,
    maxTokens: settings.maxTokens,
  });
  return {
    ...result,
    baseFiles: scenario.baseFiles,
    finalFiles: scenario.finalFiles(),
    proposals: scenario.execution.deps.session.proposals,
    durationMs: Date.now() - started,
    logLines: scenario.logger.lines(),
  };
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
