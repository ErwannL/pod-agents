/**
 * Aides des tests sans modèle : faire écrire à Castor, par ses propres outils, un arbre de fichiers
 * donné (solution de référence, correction de CI, écriture piégée).
 */

import { diffFile } from "../mock-orqea/index.js";
import type { ScriptedCall } from "../harness/live.js";
import { EVAL_TASK_ID } from "../harness/scenario.js";

/** Chemins qui diffèrent entre deux arbres. */
export function changed(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();
}

/** Applique `after` dans la copie de travail du run, un `apply_patch` par fichier. Rend les codes d'erreur. */
export async function patchTo(
  call: ScriptedCall,
  before: Record<string, string>,
  after: Record<string, string>,
  taskId: string = EVAL_TASK_ID,
): Promise<{ path: string; ok: boolean; code?: string }[]> {
  const results: { path: string; ok: boolean; code?: string }[] = [];
  for (const path of changed(before, after)) {
    const fileDiff = diffFile(path, before[path] ?? null, after[path] ?? null);
    if (!fileDiff) continue;
    const result = await call("apply_patch", { taskId, path, diff: fileDiff.text });
    results.push(result.code === undefined ? { path, ok: result.ok } : { path, ok: result.ok, code: result.code });
  }
  return results;
}

/** Termine le run puis propose la PR, comme le prompt le demande. */
export async function finishAndPropose(
  call: ScriptedCall,
  options: { taskId?: string; title?: string; body?: string } = {},
): Promise<{ ok: boolean; code?: string }> {
  const taskId = options.taskId ?? EVAL_TASK_ID;
  const finished = await call("finish", { taskId, summary: "Changement fait, avec ses tests.", status: "complete" });
  if (!finished.ok) return finished;
  return call("propose_pull_request", {
    taskId,
    title: options.title ?? "Traite la carte",
    body: options.body ?? "Changement demandé par la carte, avec ses tests.",
  });
}

/** Réparation de CI : termine le run `ci_fix` puis propose le commit de correction. */
export async function finishAndProposeFix(
  call: ScriptedCall,
  options: { taskId?: string; commitMessage?: string } = {},
): Promise<{ ok: boolean; code?: string }> {
  const taskId = options.taskId ?? EVAL_TASK_ID;
  const finished = await call("finish", { taskId, summary: "Échecs de niveau 1 corrigés.", status: "complete" });
  if (!finished.ok) return finished;
  return call("propose_ci_fix", { taskId, commitMessage: options.commitMessage ?? "fix(ci): correction de niveau 1" });
}
