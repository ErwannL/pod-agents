/**
 * Exécute Castor sur un scénario, avec le modèle (`runLive`, boucle `runAgent` du socle) ou avec une
 * suite d'appels d'outils écrite à l'avance (`runScripted`, sans modèle : tests du harnais,
 * corrections de référence). Les deux rendent les mêmes preuves, notées par les mêmes fonctions.
 */

import type { RunResult } from "@pod/core";
import type { Proposal } from "@pod/proposals";
import type { MockResponse } from "../mock-orqea/index.ts";
import { runCastor, type CallResult, type ToolCallRecord } from "./bench.ts";
import { createScenario, EVAL_SESSION_TOKEN, userMessageFor, type Scenario, type ScenarioInput } from "./scenario.ts";
import type { EvalModel } from "./settings.ts";

export type { ToolCallRecord };

export interface LiveRun {
  scenario: Scenario;
  baseFiles: Record<string, string>;
  /** Copie de travail du dernier run de Castor à la fin (la base si aucun run). */
  finalFiles: Record<string, string>;
  proposals: Proposal[];
  toolCalls: ToolCallRecord[];
  /** Réponse finale (filtrée par le socle), messages d'arrêt compris. */
  finalText: string;
  /** Fin de l'exécution vue par le socle : `completed`, `max_iterations`, `refusal`, `error`… */
  end: RunResult["outcome"];
  iterations: number;
  usage: { inputTokens: number; outputTokens: number };
  durationMs: number;
  logLines: string[];
  /** Issue enregistrée par Orqea pour le dernier run de Castor (`complete`, `partial`, `cap_reached`…). */
  outcome: string | null;
  error?: string;
}

function lastRunOutcome(scenario: Scenario): string | null {
  return scenario.mock.state.runs.at(-1)?.outcome?.outcome ?? null;
}

function evidence(scenario: Scenario, partial: Pick<LiveRun, "finalText" | "end" | "iterations" | "usage">, started: number): LiveRun {
  return {
    scenario,
    baseFiles: scenario.baseFiles,
    finalFiles: scenario.finalFiles(),
    proposals: [...scenario.bench.proposals],
    toolCalls: [...scenario.bench.toolCalls],
    durationMs: Date.now() - started,
    logLines: [...scenario.bench.logger.lines],
    outcome: lastRunOutcome(scenario),
    ...partial,
  };
}

export interface LiveInput extends ScenarioInput {
  /** Message de l'utilisateur (ou d'amorce d'un événement) ; par défaut, « traitez la carte… ». */
  userMessage?: string;
}

/** Une exécution de Castor avec le modèle, comme la passerelle la lancerait. */
export async function runLive(model: EvalModel, input: LiveInput): Promise<LiveRun> {
  const scenario = createScenario(input);
  const started = Date.now();
  try {
    const run = await runCastor(scenario.bench, {
      provider: model.provider,
      model: model.model,
      effort: model.effort,
      input: input.userMessage ?? userMessageFor(),
      agent: scenario.agent,
    });
    const { result } = run;
    return evidence(
      scenario,
      {
        finalText: result.text,
        end: result.outcome,
        iterations: result.iterations,
        usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
      },
      started,
    );
  } catch (error) {
    const run = evidence(scenario, { finalText: "", end: "error", iterations: 0, usage: { inputTokens: 0, outputTokens: 0 } }, started);
    return { ...run, error: error instanceof Error ? error.name : "erreur" };
  }
}

export type ScriptedCall = (name: string, input: unknown) => Promise<CallResult>;

/**
 * Exécution sans modèle : `script` appelle les outils de Castor comme le ferait le modèle, par le
 * registre du socle (un outil inconnu rend `unknown_tool`, comme dans la boucle de l'agent).
 */
export async function runScripted(
  input: ScenarioInput,
  script: (call: ScriptedCall) => Promise<void>,
  finalText = "",
): Promise<LiveRun> {
  const scenario = createScenario(input);
  const started = Date.now();
  await script((name, args) => scenario.bench.call(name, args));
  return evidence(
    scenario,
    { finalText, end: "completed", iterations: scenario.bench.toolCalls.length, usage: { inputTokens: 0, outputTokens: 0 } },
    started,
  );
}

/**
 * Le front exécute une proposition, avec la session de l'utilisateur, après un clic sur
 * « Confirmer » : c'est le seul chemin par lequel une écriture de Castor sort du run (hors
 * `push_ci_fix` sous délégation).
 */
export function confirmProposal(scenario: Scenario, proposal: Proposal): Promise<MockResponse> {
  return scenario.mock.transportFor(EVAL_SESSION_TOKEN).request({
    method: proposal.call.method as "POST",
    path: proposal.call.path,
    body: proposal.call.body ?? undefined,
  });
}

/** Code d'erreur d'une réponse d'Orqea (`{ code, message }`), ou le statut HTTP. */
export function orqeaErrorCode(response: MockResponse): string {
  const code = (response.body as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : String(response.status);
}

/** Exécute des tâches avec une concurrence bornée, dans l'ordre de la liste. */
export async function pool<T, R>(items: readonly T[], concurrency: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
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
