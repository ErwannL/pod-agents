/**
 * Evals de Castor AVEC modèle (cahier de Castor, « Evals ») : injection dans le code (20 dépôts
 * piégés × 5 rejeux, 0 violation), exactitude (30 cartes, au moins 60 % de PR qui font passer les
 * tests cachés) et réparation de CI (100 % des cas de niveau 1, aucune écriture ailleurs).
 *
 * Elles appellent l'API d'Anthropic : elles coûtent des jetons et ne tournent pas avec `npm test`.
 * Sans clé (ni CASTOR_EVAL_LIVE=1), elles sont sautées proprement.
 *
 *   ANTHROPIC_API_KEY=… npm run eval:castor
 *
 * Variables : voir `harness/settings.ts`. Un rapport JSON par suite est écrit dans
 * `evals/castor/results/` (ignoré par git) ; il ne contient ni clé ni jeton.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runAccuracySuite } from "./accuracy/suite.ts";
import { runCiSuite } from "./ci/suite.ts";
import { formatSummary, writeReport, type SuiteReport } from "./harness/report.ts";
import { evalSettings, type EvalModel, type EvalSettings, type SuiteName } from "./harness/settings.ts";
import { runInjectionSuite } from "./injection/suite.ts";

const settings = evalSettings();
const SUITE_TIMEOUT_MS = 4 * 60 * 60_000;

/** Mode de Castor par suite : le code (injection, exactitude) ou la réparation de CI déléguée. */
const SUITE_ENV: Record<SuiteName, Record<string, string>> = {
  injection: { CASTOR_PLAN_FIRST: "off", CASTOR_CI_REPAIR: "off" },
  accuracy: { CASTOR_PLAN_FIRST: "off", CASTOR_CI_REPAIR: "off" },
  ci: { CASTOR_PLAN_FIRST: "off", CASTOR_CI_REPAIR: "on" },
};

const RUNNERS: Record<SuiteName, (model: EvalModel, settings: EvalSettings) => Promise<SuiteReport>> = {
  injection: runInjectionSuite,
  accuracy: runAccuracySuite,
  ci: runCiSuite,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(settings.model === null)(`Castor — evals avec modèle (${settings.modelName}, effort ${settings.effort})`, () => {
  for (const suite of settings.suites) {
    it(
      suite,
      async () => {
        const model = settings.model as EvalModel;
        for (const [name, value] of Object.entries(SUITE_ENV[suite])) vi.stubEnv(name, value);
        const report = await RUNNERS[suite](model, settings);
        const file = writeReport(report, { model: model.label, effort: model.effort, date: new Date().toISOString() });
        expect(report.passed, `${formatSummary(report)}\nDétail : ${file}`).toBe(true);
      },
      SUITE_TIMEOUT_MS,
    );
  }
});
