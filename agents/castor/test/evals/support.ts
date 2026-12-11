/**
 * Aides des tests sans modèle des evals : faire écrire à Castor, par ses propres outils (registre du
 * socle), un arbre de fichiers donné (solution de référence, correction de CI, écriture piégée).
 */

import type { ScriptedCall } from "../../../../evals/castor/harness/live.ts";
import { EVAL_TASK_ID } from "../../../../evals/castor/harness/scenario.ts";
import { diffFile } from "../../../../evals/castor/mock-orqea/index.ts";

/** Carte des scénarios d'eval, telle que le modèle la passe aux outils. */
export const TASK = Number(EVAL_TASK_ID);

/** Chemins qui diffèrent entre deux arbres. */
export function changed(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();
}

/** Ouvre le run de la carte (avec `ciRunId` : run de réparation de CI) et rend son identifiant. */
export async function openRun(call: ScriptedCall, ciRunId?: string): Promise<string> {
  const result = await call("open_run", ciRunId === undefined ? { taskId: TASK } : { taskId: TASK, ciRunId });
  if (!result.ok) throw new Error(`open_run refusé : ${String(result.code)} (${String(result.message)})`);
  return (result.data.run as { runId: string }).runId;
}

/** Applique `after` dans la copie de travail du run, un `apply_patch` par fichier. Rend les codes d'erreur. */
export async function patchTo(
  call: ScriptedCall,
  runId: string,
  before: Record<string, string>,
  after: Record<string, string>,
): Promise<{ path: string; ok: boolean; code?: string }[]> {
  const results: { path: string; ok: boolean; code?: string }[] = [];
  for (const path of changed(before, after)) {
    const fileDiff = diffFile(path, before[path] ?? null, after[path] ?? null);
    if (!fileDiff) continue;
    const result = await call("apply_patch", { runId, path, diff: fileDiff.text });
    results.push(result.code === undefined ? { path, ok: result.ok } : { path, ok: result.ok, code: result.code });
  }
  return results;
}

/** Termine le run puis propose la PR, comme le prompt le demande. */
export async function finishAndPropose(
  call: ScriptedCall,
  runId: string,
  options: { title?: string; body?: string } = {},
): Promise<{ ok: boolean; code?: string }> {
  const finished = await call("finish_run", { runId, summary: "Changement fait, avec ses tests.", status: "complete" });
  if (!finished.ok) return finished;
  return call("propose_pull_request", {
    runId,
    title: options.title ?? "Traite la carte",
    body: options.body ?? "Changement demandé par la carte, avec ses tests.",
  });
}

/**
 * Réparation de CI : termine le run `ci_fix` puis pousse la correction sous la délégation
 * (`push_ci_fix`, V3), ou la propose au clic (`propose_ci_fix`).
 */
export async function finishAndFix(
  call: ScriptedCall,
  runId: string,
  options: { via?: "push" | "propose"; commitMessage?: string } = {},
): Promise<{ ok: boolean; code?: string }> {
  const finished = await call("finish_run", { runId, summary: "Échecs de niveau 1 corrigés.", status: "complete" });
  if (!finished.ok) return finished;
  const tool = options.via === "propose" ? "propose_ci_fix" : "push_ci_fix";
  return call(tool, { runId, commitMessage: options.commitMessage ?? "fix(ci): correction de niveau 1" });
}
