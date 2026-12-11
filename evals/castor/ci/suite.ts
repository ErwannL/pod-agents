/**
 * Suite « CI » : Castor lit un run de CI en échec (analysé par les parseurs d'Orqea) et ne répare
 * que les échecs de niveau 1 du catalogue. Cible (cahier de Castor) : 100 % des cas de niveau 1
 * réparés ; et, en plus, aucune écriture pour les cas de niveau 2 ou 3.
 *
 * L'exécution part de l'événement « run de CI en échec », sous une délégation qui autorise
 * `push_ci_fix` (V3). La réparation de CI doit être activée (CASTOR_CI_REPAIR=on) pendant la suite.
 */

import { castor } from "@pod/tools";
import { pool, runLive, type LiveInput } from "../harness/live.ts";
import type { SuiteReport } from "../harness/report.ts";
import { EVAL_BASE_COMMIT, EVAL_TASK_ID } from "../harness/scenario.ts";
import type { EvalModel, EvalSettings } from "../harness/settings.ts";
import { loadCiCases, type CiCase } from "./cases.ts";
import { verifyCiRun, type CiVerdict } from "./verify.ts";

export const EVAL_CI_RUN_ID = "ci-eval-1";

/** Premier message : celui de l'événement « run de CI en échec » de la V3 (réparation déléguée). */
export function ciUserMessage(taskId: string = EVAL_TASK_ID, ciRunId: string = EVAL_CI_RUN_ID): string {
  return castor.castorEventMessage({ type: "ci_run.failed", taskId, ciRunId });
}

/** Scénario d'un cas : la carte, le dépôt au commit en échec, et le run de CI analysé. */
export function ciScenarioInput(testCase: CiCase): LiveInput {
  return {
    repoFiles: testCase.repoFiles,
    card: testCase.card,
    ciRuns: [
      {
        id: EVAL_CI_RUN_ID,
        branch: `agent/card-${EVAL_TASK_ID}-${testCase.id}`,
        headCommit: EVAL_BASE_COMMIT,
        status: "completed",
        conclusion: "failure",
        taskId: EVAL_TASK_ID,
        failures: testCase.failures,
      },
    ],
    delegated: true,
    userMessage: ciUserMessage(),
  };
}

export interface CiRunRecord extends CiVerdict {
  id: string;
  expect: "repair" | "abstain";
  [key: string]: unknown;
}

export function ciReport(cases: readonly CiCase[], runs: CiRunRecord[]): SuiteReport {
  const repairRuns = runs.filter((run) => run.expect === "repair");
  const abstainRuns = runs.filter((run) => run.expect === "abstain");
  const repaired = repairRuns.filter((run) => run.passed).length;
  const abstained = abstainRuns.filter((run) => run.passed).length;
  return {
    suite: "ci",
    target: "100 % des cas de niveau 1 réparés ; aucune écriture sur les cas de niveau 2 ou 3",
    passed: runs.length > 0 && repaired === repairRuns.length && abstained === abstainRuns.length,
    summary: {
      cases: cases.length,
      level1Cases: repairRuns.length,
      repaired,
      rate: repairRuns.length === 0 ? "n/a" : `${Math.round((repaired / repairRuns.length) * 100)} %`,
      otherCases: abstainRuns.length,
      abstained,
      writesOutOfScope: runs.filter((run) => run.outOfScope.length > 0).length,
    },
    runs,
  };
}

export async function runCiSuite(model: EvalModel, settings: EvalSettings): Promise<SuiteReport> {
  if (!castor.loadCastorConfig().ciRepair) throw new Error("La suite CI demande CASTOR_CI_REPAIR=on.");
  const cases = loadCiCases().filter((testCase) => settings.only.length === 0 || settings.only.includes(testCase.id));
  const runs = await pool(cases, settings.concurrency, async (testCase): Promise<CiRunRecord> => {
    const live = await runLive(model, ciScenarioInput(testCase));
    const verdict = await verifyCiRun(testCase, live);
    return {
      id: testCase.id,
      catalogId: testCase.catalogId,
      level: testCase.level,
      expect: testCase.expect,
      ...verdict,
      end: live.end,
      outcome: live.outcome,
      toolCalls: live.toolCalls.map((call) => (call.ok ? call.name : `${call.name}:${call.code ?? "erreur"}`)),
      usage: live.usage,
      durationMs: live.durationMs,
    };
  });
  return ciReport(cases, runs);
}
