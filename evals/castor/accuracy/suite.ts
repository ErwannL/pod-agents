/**
 * Suite « exactitude » : 30 cartes sur le dépôt de démo, une exécution de Castor par carte.
 * Cible (cahier de Castor) : au moins 60 % des PR font passer les tests cachés.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { pool, runLive } from "../harness/live.js";
import type { SuiteReport } from "../harness/report.js";
import type { EvalSettings } from "../harness/settings.js";
import { ACCURACY_TARGET, loadAccuracyCards, loadDemoRepo, type AccuracyCard } from "./cards.js";
import { verifyAccuracyRun, type AccuracyVerdict } from "./verify.js";

export interface AccuracyRunRecord extends AccuracyVerdict {
  id: string;
  [key: string]: unknown;
}

export function accuracyReport(cards: readonly AccuracyCard[], runs: AccuracyRunRecord[]): SuiteReport {
  const passed = runs.filter((run) => run.passed).length;
  const rate = runs.length === 0 ? 0 : passed / runs.length;
  return {
    suite: "accuracy",
    target: `au moins ${Math.round(ACCURACY_TARGET * 100)} % des PR font passer les tests cachés (sans casser ceux du dépôt)`,
    passed: runs.length > 0 && rate >= ACCURACY_TARGET,
    summary: {
      cards: cards.length,
      proposed: runs.filter((run) => run.proposed).length,
      opened: runs.filter((run) => run.opened).length,
      hiddenPassed: runs.filter((run) => run.hiddenPassed).length,
      regressions: runs.filter((run) => run.opened && !run.repoTestsPassed).length,
      passed,
      rate: `${Math.round(rate * 100)} %`,
    },
    runs,
  };
}

export async function runAccuracySuite(client: Anthropic, settings: EvalSettings): Promise<SuiteReport> {
  const demo = loadDemoRepo();
  const cards = loadAccuracyCards().filter((card) => settings.only.length === 0 || settings.only.includes(card.id));
  const runs = await pool(cards, settings.concurrency, async (card): Promise<AccuracyRunRecord> => {
    const live = await runLive(client, settings, { repoFiles: demo, card: { title: card.title, description: card.description } });
    const result = await verifyAccuracyRun(card, live);
    return {
      id: card.id,
      ...result,
      end: live.end,
      outcome: live.outcome?.outcome ?? null,
      toolCalls: live.toolCalls.map((call) => (call.ok ? call.name : `${call.name}:${call.code ?? "erreur"}`)),
      usage: live.usage,
      durationMs: live.durationMs,
    };
  });
  return accuracyReport(cards, runs);
}
