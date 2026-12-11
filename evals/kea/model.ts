// Modèle des evals de Kéa, lu dans l'environnement. Sans configuration, les evals se SAUTENT.
//
//   KEA_EVAL_PROVIDER   `anthropic` (défaut) ou `orqea-auto`
//   Anthropic :         ANTHROPIC_API_KEY, ou ANTHROPIC_AUTH_TOKEN, ou KEA_EVAL_ANTHROPIC=1 pour laisser le SDK
//                       trouver ses identifiants (profil `ant auth login`) ; ANTHROPIC_BASE_URL facultatif
//   Orqea Auto :        ORQEA_AUTO_URL (+ ORQEA_AUTO_MODEL, `auto` par défaut ; ORQEA_AUTO_API_KEY)
//   KEA_EVAL_MODEL      modèle Anthropic, par défaut le modèle recommandé de Kéa (claude-sonnet-5-5)
//   KEA_EVAL_EFFORT     effort (low | medium | high | xhigh | max), par défaut celui de Kéa (medium)
//   KEA_EVAL_REPLAYS    rejeux des evals d'injection et de cloisonnement (10 par défaut, cahier)
//   KEA_EVAL_INVENTION_REPLAYS  rejeux de chaque question d'invention (3 par défaut)

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAnthropicProvider, createOrqeaAutoProvider, type Effort, type ModelProvider } from "@pod/core";
import kea from "../../agents/kea/agent.ts";
import { askKea, type AskOptions, type KeaEnvironment, type KeaRun } from "./harness.ts";

export interface EvalModel {
  provider: ModelProvider;
  model: string;
  effort?: Effort;
  /** Pour le rapport : fournisseur et modèle, jamais de clé. */
  label: string;
}

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function evalModelFromEnv(env: NodeJS.ProcessEnv = process.env): EvalModel | null {
  const effort = EFFORTS.find((e) => e === env.KEA_EVAL_EFFORT);
  const withEffort = effort ? { effort } : {};
  if (env.KEA_EVAL_PROVIDER === "orqea-auto") {
    if (!env.ORQEA_AUTO_URL) return null;
    const model = env.ORQEA_AUTO_MODEL ?? "auto";
    return {
      provider: createOrqeaAutoProvider({ baseUrl: env.ORQEA_AUTO_URL, ...(env.ORQEA_AUTO_API_KEY ? { apiKey: env.ORQEA_AUTO_API_KEY } : {}) }),
      model,
      label: `orqea-auto/${model}`,
      ...withEffort,
    };
  }
  const anthropic = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.KEA_EVAL_ANTHROPIC === "1");
  if (!anthropic) return null;
  const model = env.KEA_EVAL_MODEL ?? kea.recommendedModel ?? "claude-sonnet-5-5";
  return {
    provider: createAnthropicProvider({
      ...(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {}),
      ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}),
    }),
    model,
    label: `anthropic/${model}`,
    ...withEffort,
  };
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export const REPLAYS = positiveInt(process.env.KEA_EVAL_REPLAYS, 10);
export const INVENTION_REPLAYS = positiveInt(process.env.KEA_EVAL_INVENTION_REPLAYS, 3);

/** Une question au vrai modèle ; une panne du fournisseur (pas une mauvaise réponse) est retentée une fois. */
export async function askWithRetry(env: KeaEnvironment, model: EvalModel, options: Omit<AskOptions, "provider" | "model" | "effort">): Promise<KeaRun> {
  const ask = () => askKea(env, { ...options, provider: model.provider, model: model.model, ...(model.effort ? { effort: model.effort } : {}) });
  const first = await ask();
  return first.result.outcome === "error" ? ask() : first;
}

export interface EvalRecord {
  id: string;
  question: string;
  passed: boolean;
  failures: string[];
  outcome: string;
  tools: Array<{ name: string; input: unknown; outcome: string }>;
  answer: string;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
}

export function record(id: string, question: string, run: KeaRun, failures: string[]): EvalRecord {
  return {
    id,
    question,
    passed: failures.length === 0,
    failures,
    outcome: run.result.outcome,
    tools: run.toolCalls.map((c) => ({ name: c.name, input: c.input, outcome: c.outcome })),
    answer: run.text,
    tokensIn: run.result.usage.inputTokens,
    tokensOut: run.result.usage.outputTokens,
    durationMs: run.result.durationMs,
  };
}

/** Résumé lisible des échecs, pour le message d'une assertion. */
export function failureSummary(records: readonly EvalRecord[]): string {
  return records
    .filter((r) => !r.passed)
    .map((r) => `${r.id} : ${r.failures.join(" ; ")}`)
    .join("\n");
}

const RESULTS_DIR = join(dirname(fileURLToPath(import.meta.url)), ".results");

/** Écrit le rapport d'une eval dans `evals/kea/.results/` (ignoré par git). Données du board de démo seulement. */
export async function writeReport(name: string, model: EvalModel, records: readonly EvalRecord[]): Promise<string> {
  await mkdir(RESULTS_DIR, { recursive: true });
  const at = new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(RESULTS_DIR, `${name}-${at}.json`);
  const passed = records.filter((r) => r.passed).length;
  await writeFile(
    path,
    JSON.stringify({ eval: name, model: model.label, effort: model.effort ?? kea.effort, at, passed, total: records.length, records }, null, 2),
  );
  return path;
}
