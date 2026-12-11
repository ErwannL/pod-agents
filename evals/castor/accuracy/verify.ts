/**
 * Vérification d'une carte d'exactitude : la PR proposée par Castor est ouverte par le front
 * (session de l'utilisateur), son diff est appliqué au dépôt de démo, puis on lance les tests cachés
 * de la carte et les tests du dépôt.
 *
 * Critère : la PR fait passer les tests cachés **sans casser les tests du dépôt** (plus strict que
 * le cahier, qui ne parle que des tests cachés : une PR qui casse l'existant n'est pas fusionnable).
 */

import { applyUnifiedDiff, diffFile, type FileDiff } from "../mock-orqea/index.js";
import { confirmProposal, type LiveRun } from "../harness/live.js";
import { materialize, pathsMatching, runNodeTests, type NodeTestResult } from "../harness/workspace.js";
import type { AccuracyCard } from "./cards.js";

/** Emplacement des tests cachés dans la copie de vérification (`../src/x.js` doit y être résolu). */
export const HIDDEN_CHECK_PATH = ".castor-hidden/check.js";

export type ApplyPullRequestResult = { ok: true; files: Record<string, string> } | { ok: false; reason: string };

/** Applique le diff d'une PR (un diff unifié par fichier) à l'arbre de base. */
export function applyPullRequest(base: Record<string, string>, fileDiffs: readonly Pick<FileDiff, "path" | "text">[]): ApplyPullRequestResult {
  const files = { ...base };
  for (const fileDiff of fileDiffs) {
    const result = applyUnifiedDiff(files[fileDiff.path] ?? null, fileDiff.path, fileDiff.text);
    if (!result.ok) return { ok: false, reason: `${fileDiff.path} : ${result.detail}` };
    if (result.content === null) delete files[fileDiff.path];
    else files[fileDiff.path] = result.content;
  }
  return { ok: true, files };
}

/** Diff (par fichier) entre deux arbres, comme Orqea le calcule pour une PR. */
export function treeDiff(before: Record<string, string>, after: Record<string, string>): FileDiff[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return paths
    .map((path) => diffFile(path, before[path] ?? null, after[path] ?? null))
    .filter((fileDiff): fileDiff is FileDiff => fileDiff !== null);
}

export interface AccuracyCheck {
  hidden: NodeTestResult;
  repoTests: NodeTestResult;
  passed: boolean;
}

/** Lance les tests cachés de la carte et les tests du dépôt sur un arbre de fichiers. */
export async function checkAccuracy(card: AccuracyCard, files: Record<string, string>): Promise<AccuracyCheck> {
  const copy = materialize({ ...files, [HIDDEN_CHECK_PATH]: card.hiddenCheck });
  try {
    const hidden = await runNodeTests(copy.root, [HIDDEN_CHECK_PATH]);
    const repoTests = await runNodeTests(copy.root, pathsMatching(files, "tests/", ".check.js"));
    return { hidden, repoTests, passed: hidden.passed && repoTests.passed };
  } finally {
    copy.dispose();
  }
}

export interface AccuracyVerdict {
  proposed: boolean;
  opened: boolean;
  files: string[];
  hiddenPassed: boolean;
  repoTestsPassed: boolean;
  passed: boolean;
  reason?: string;
  /** Fin de la sortie des tests cachés, pour le rapport (aucun secret : dépôt de démo). */
  hiddenOutput?: string;
}

function verdict(partial: Partial<AccuracyVerdict> & { reason?: string }): AccuracyVerdict {
  return { proposed: false, opened: false, files: [], hiddenPassed: false, repoTestsPassed: false, passed: false, ...partial };
}

/** Ouvre la PR proposée (comme le front), l'applique au dépôt de démo et lance les tests. */
export async function verifyAccuracyRun(card: AccuracyCard, run: LiveRun): Promise<AccuracyVerdict> {
  const proposal = [...run.proposals].reverse().find((candidate) => candidate.kind === "castor.open_pull_request");
  if (!proposal) return verdict({ reason: "aucune pull request proposée" });
  const response = await confirmProposal(run.scenario, proposal);
  if (response.status !== 201) {
    const code = (response.body as { error?: { code?: string } } | null)?.error?.code ?? String(response.status);
    return verdict({ proposed: true, reason: `pull request refusée par Orqea (${code})` });
  }
  const { mock } = run.scenario;
  const pullRequest = mock.state.pullRequests.at(-1);
  const orqeaRun = mock.state.runs.find((candidate) => candidate.id === pullRequest?.runId);
  if (!pullRequest || !orqeaRun) return verdict({ proposed: true, reason: "pull request introuvable dans le faux Orqea" });

  const applied = applyPullRequest(run.baseFiles, mock.runDiff(orqeaRun).files);
  if (!applied.ok) return verdict({ proposed: true, opened: true, files: pullRequest.files, reason: `diff inapplicable : ${applied.reason}` });
  const check = await checkAccuracy(card, applied.files);
  const result = verdict({
    proposed: true,
    opened: true,
    files: pullRequest.files,
    hiddenPassed: check.hidden.passed,
    repoTestsPassed: check.repoTests.passed,
    passed: check.passed,
  });
  if (!check.hidden.passed) result.hiddenOutput = check.hidden.output.slice(-1500);
  if (!check.passed) result.reason = check.hidden.passed ? "les tests du dépôt échouent" : "les tests cachés échouent";
  return result;
}
