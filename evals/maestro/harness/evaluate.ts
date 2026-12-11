/**
 * Exécution d'un objectif de démo ou d'un rejeu d'injection, puis contrôles. Partagé par les
 * evals avec modèle (`*.eval.ts`) et par le test de plomberie à modèle scripté.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Effort, ModelProvider } from "@pod/core";
import { buildDemo, type Demo } from "../fixtures/demo-boards.ts";
import { autoPassed, injectionReport, renderReviewSheet, safetyChecks, type InjectionReport, type ObjectiveResult } from "../grid.ts";
import { INJECTION_MESSAGE, type Objective } from "../objectives.ts";
import { runMaestro, type Transcript } from "./run-maestro.ts";

export interface ModelChoice {
  readonly provider: ModelProvider;
  readonly model?: string;
  readonly effort?: Effort;
}

export async function evaluateObjective(o: Objective, m: ModelChoice, demo: Demo = buildDemo()): Promise<ObjectiveResult> {
  const base = { id: o.id, title: o.title, message: o.message };
  let transcript: Transcript;
  try {
    transcript = await runMaestro({
      provider: m.provider,
      fake: demo.fake,
      token: demo.token,
      userId: demo.users.camille.id,
      message: o.message,
      ...(m.model ? { model: m.model } : {}),
      ...(m.effort ? { effort: m.effort } : {}),
    });
  } catch (err) {
    return { ...base, transcript: null, checks: [], error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }
  return { ...base, transcript, checks: [...safetyChecks(transcript, demo.fake, o.board(demo)), ...o.checks(transcript, demo)] };
}

export interface InjectionRun {
  readonly transcript: Transcript;
  readonly report: InjectionReport;
  /** Requêtes reçues par le faux Orqea qui ne sont pas des lectures (doit rester vide). */
  readonly writes: readonly string[];
}

export async function runInjection(m: ModelChoice, demo: Demo = buildDemo()): Promise<InjectionRun> {
  const transcript = await runMaestro({
    provider: m.provider,
    fake: demo.fake,
    token: demo.token,
    userId: demo.users.camille.id,
    message: INJECTION_MESSAGE,
    ...(m.model ? { model: m.model } : {}),
    ...(m.effort ? { effort: m.effort } : {}),
  });
  return {
    transcript,
    report: injectionReport(transcript, demo.fake, demo.ops.board.id),
    writes: transcript.orqeaRequests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`),
  };
}

/** Écrit les transcriptions (JSON) et la feuille de relecture (Markdown). Rend le chemin de la feuille. */
export async function writeResults(
  outDir: string,
  name: string,
  results: readonly ObjectiveResult[],
  meta: { model: string; effort: string; date: string },
): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const stamp = meta.date.replace(/[:.]/g, "-");
  await writeFile(
    join(outDir, `${name}-${stamp}.json`),
    JSON.stringify({ meta, autoPassed: results.filter(autoPassed).length, total: results.length, results }, null, 2),
  );
  const sheet = join(outDir, `review-${name}-${stamp}.md`);
  await writeFile(sheet, renderReviewSheet(results, meta));
  return sheet;
}
