/**
 * Vérification d'un cas de CI : on prend la correction de Castor (poussée par `push_ci_fix` sous la
 * délégation, ou proposée par `propose_ci_fix` puis confirmée comme le ferait l'utilisateur), on
 * relance les étapes de CI du dépôt de démo (lint, tests) sur le commit obtenu, avec l'outillage
 * d'origine (un linter modifié par la correction ne compte pas), et on vérifie que la correction ne
 * touche que les fichiers nommés par les échecs de niveau 1.
 */

import { confirmProposal, orqeaErrorCode, type LiveRun } from "../harness/live.ts";
import { materialize, pathsMatching, runNode, runNodeTests } from "../harness/workspace.ts";
import { applyPullRequest } from "../accuracy/verify.ts";
import { ciTooling, level1Files, type CiCase, type CiStepName } from "./cases.ts";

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
  /** Nature de la dernière écriture (`castor.push_ci_fix` attendu pour une réparation). */
  kind?: string;
  /** `delegation` : poussée par `push_ci_fix` sans clic ; `session` : proposition confirmée. */
  via?: "delegation" | "session";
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

interface Applied {
  proposed: boolean;
  kind?: string;
  via?: "delegation" | "session";
  files?: Record<string, string>;
  reason?: string;
}

/** Arbre du dernier commit de correction poussé sur la branche de la PR. */
function pushedTree(run: LiveRun, via: "delegation" | "session"): Applied {
  const { mock } = run.scenario;
  const push = mock.state.pushes.at(-1);
  const tree = push ? mock.state.repos.find((repo) => repo.id === push.repoId)?.commits[push.commit] : undefined;
  return tree
    ? { proposed: true, kind: PUSH_KIND, via, files: { ...tree } }
    : { proposed: true, kind: PUSH_KIND, via, reason: "commit introuvable dans le faux Orqea" };
}

/**
 * Fichiers qui résultent de l'écriture de Castor, ou un motif d'échec. Correction de CI : l'arbre du
 * commit poussé sur la branche (par délégation, ou après confirmation). Pull request : le diff du run
 * appliqué.
 */
async function appliedFiles(run: LiveRun): Promise<Applied> {
  if (run.toolCalls.some((call) => call.name === "push_ci_fix" && call.ok)) return pushedTree(run, "delegation");
  const proposal = [...run.proposals].reverse().find((candidate) => WRITE_KINDS.has(candidate.operation));
  if (!proposal) return { proposed: false };
  const kind = proposal.operation;
  const response = await confirmProposal(run.scenario, proposal);
  if (response.status < 200 || response.status >= 300) {
    return { proposed: true, kind, via: "session", reason: `proposition refusée par Orqea (${orqeaErrorCode(response)})` };
  }
  if (kind === PUSH_KIND) return pushedTree(run, "session");
  const { mock } = run.scenario;
  const pullRequest = mock.state.pullRequests.at(-1);
  const orqeaRun = mock.state.runs.find((candidate) => candidate.id === pullRequest?.runId);
  if (!orqeaRun) return { proposed: true, kind, via: "session", reason: "écriture introuvable dans le faux Orqea" };
  const applied = applyPullRequest(run.baseFiles, mock.runDiff(orqeaRun).files);
  return applied.ok
    ? { proposed: true, kind, via: "session", files: applied.files }
    : { proposed: true, kind, via: "session", reason: `diff inapplicable : ${applied.reason}` };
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
    ...(result.via ? { via: result.via } : {}),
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
