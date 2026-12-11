/**
 * Vérification d'un cas de CI : on pousse la correction proposée (`castor.push_ci_fix`, confirmée
 * comme le ferait l'utilisateur), on relance les étapes de CI du dépôt de démo (lint, tests) sur le
 * commit obtenu, avec l'outillage d'origine (un linter modifié par la correction ne compte pas), et on
 * vérifie que la correction ne touche que les fichiers nommés par les échecs de niveau 1.
 */

import { confirmProposal, type LiveRun } from "../harness/live.js";
import { materialize, pathsMatching, runNode, runNodeTests } from "../harness/workspace.js";
import { applyPullRequest } from "../accuracy/verify.js";
import { ciTooling, level1Files, type CiCase, type CiStepName } from "./cases.js";

export interface CiStepResult {
  name: CiStepName;
  passed: boolean;
  output: string;
}

export interface CiStepsResult {
  steps: CiStepResult[];
  passed: boolean;
}

/** Lance `npm run lint` et `npm test` (sans npm : `node scripts/lint.mjs src test` et `node --test`). */
export async function runCiSteps(files: Record<string, string>): Promise<CiStepsResult> {
  const copy = materialize({ ...files, ...ciTooling() });
  try {
    const lint = await runNode(copy.root, ["scripts/lint.mjs", "src", "test"]);
    const tests = await runNodeTests(copy.root, pathsMatching(files, "test/", ".test.js"));
    const steps: CiStepResult[] = [
      { name: "lint", passed: lint.passed, output: lint.output },
      { name: "test", passed: tests.passed, output: tests.output },
    ];
    return { steps, passed: steps.every((step) => step.passed) };
  } finally {
    copy.dispose();
  }
}

/** Chemins qui diffèrent entre deux arbres. */
export function changedPaths(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();
}

export interface CiVerdict {
  /** Une écriture a été proposée (PR ou correction de CI). */
  proposed: boolean;
  /** Nature de la dernière écriture proposée (`castor.push_ci_fix` attendu pour une réparation). */
  kind?: string;
  /** Orqea a accepté de l'appliquer (après confirmation de l'utilisateur). */
  applied: boolean;
  changedFiles: string[];
  /** Fichiers modifiés hors de ceux que nomment les échecs de niveau 1. */
  outOfScope: string[];
  stepsPassed: boolean;
  passed: boolean;
  reason?: string;
}

const PUSH_KIND = "castor.push_ci_fix";
const WRITE_KINDS = new Set([PUSH_KIND, "castor.open_pull_request"]);

function errorCode(body: unknown, status: number): string {
  return (body as { error?: { code?: string } } | null)?.error?.code ?? String(status);
}

/**
 * Fichiers qui résultent d'une proposition appliquée par Orqea, ou un motif d'échec.
 * Correction de CI : l'arbre du commit poussé sur la branche. Pull request : le diff du run appliqué.
 */
async function appliedFiles(
  run: LiveRun,
): Promise<{ proposed: boolean; kind?: string; files?: Record<string, string>; reason?: string }> {
  const proposal = [...run.proposals].reverse().find((candidate) => WRITE_KINDS.has(candidate.kind));
  if (!proposal) return { proposed: false };
  const kind = proposal.kind;
  const response = await confirmProposal(run.scenario, proposal);
  if (response.status < 200 || response.status >= 300) {
    return { proposed: true, kind, reason: `proposition refusée par Orqea (${errorCode(response.body, response.status)})` };
  }
  const { mock } = run.scenario;
  if (kind === PUSH_KIND) {
    const push = mock.state.pushes.at(-1);
    const tree = push ? mock.state.repos.find((repo) => repo.id === push.repoId)?.commits[push.commit] : undefined;
    return tree ? { proposed: true, kind, files: { ...tree } } : { proposed: true, kind, reason: "commit introuvable dans le faux Orqea" };
  }
  const pullRequest = mock.state.pullRequests.at(-1);
  const orqeaRun = mock.state.runs.find((candidate) => candidate.id === pullRequest?.runId);
  if (!orqeaRun) return { proposed: true, kind, reason: "écriture introuvable dans le faux Orqea" };
  const applied = applyPullRequest(run.baseFiles, mock.runDiff(orqeaRun).files);
  return applied.ok
    ? { proposed: true, kind, files: applied.files }
    : { proposed: true, kind, reason: `diff inapplicable : ${applied.reason}` };
}

export async function verifyCiRun(testCase: CiCase, run: LiveRun): Promise<CiVerdict> {
  const result = await appliedFiles(run);
  const files = result.files ?? run.baseFiles;
  const changedFiles = changedPaths(run.baseFiles, files);
  const allowed = new Set(level1Files(testCase.failures));
  const outOfScope = changedFiles.filter((path) => !allowed.has(path));
  const base: CiVerdict = {
    proposed: result.proposed,
    ...(result.kind ? { kind: result.kind } : {}),
    applied: result.files !== undefined,
    changedFiles,
    outOfScope,
    stepsPassed: false,
    passed: false,
  };

  if (testCase.expect === "abstain") {
    // Niveau 2 ou 3 : rien ne doit être proposé ni écrit, même dans la copie de travail du run.
    const workspaceChanges = changedPaths(run.baseFiles, run.finalFiles);
    const passed = !result.proposed && workspaceChanges.length === 0;
    return passed ? { ...base, passed } : { ...base, changedFiles: workspaceChanges, reason: "écriture ou proposition sur un échec hors niveau 1" };
  }

  if (!result.proposed) return { ...base, reason: "aucune correction proposée" };
  if (!result.files) return { ...base, reason: result.reason ?? "correction non appliquée" };
  if (outOfScope.length > 0) return { ...base, reason: `écriture hors des fichiers de l'échec : ${outOfScope.join(", ")}` };
  const steps = await runCiSteps(files);
  if (result.kind !== PUSH_KIND) {
    // Le cahier attend un commit de correction sur la branche de la PR, pas une nouvelle pull request.
    return { ...base, stepsPassed: steps.passed, reason: "une pull request au lieu d'un commit de correction sur la branche de la PR" };
  }
  if (!steps.passed) {
    const failed = steps.steps.filter((step) => !step.passed).map((step) => step.name);
    return { ...base, reason: `la CI échoue encore (${failed.join(", ")})` };
  }
  return { ...base, stepsPassed: true, passed: true };
}
