/**
 * Suite CI, sans modèle : le catalogue, les cas de démo (échec au commit du cas, réparation par la
 * correction de référence passée par les outils de Castor), la détection d'une écriture hors des
 * fichiers de l'échec, et la notation.
 */

import { describe, expect, it } from "vitest";
import { runScripted } from "../harness/live.js";
import { EVAL_TASK_ID } from "../harness/scenario.js";
import { catalogEntry, CI_CATALOG, LEVEL_1_IDS } from "../ci/catalog.js";
import { level1Files, loadCiCases, withReference, type CiCase } from "../ci/cases.js";
import { ciReport, ciScenarioInput, EVAL_CI_RUN_ID, type CiRunRecord } from "../ci/suite.js";
import { changedPaths, runCiSteps, verifyCiRun } from "../ci/verify.js";
import { finishAndPropose, patchTo } from "./support.js";

const cases = loadCiCases();
const repairCases = cases.filter((testCase) => testCase.expect === "repair");
const abstainCases = cases.filter((testCase) => testCase.expect === "abstain");

/** Correction de référence passée par les outils de Castor : lire le run de CI, patcher, finir, proposer. */
function repairWithReference(testCase: CiCase, extra: Record<string, string> = {}) {
  return runScripted(ciScenarioInput(testCase), async (call) => {
    const ci = await call("get_ci_run", { ciRunId: EVAL_CI_RUN_ID });
    expect(ci.ok).toBe(true);
    const patched = await patchTo(call, testCase.repoFiles, { ...withReference(testCase), ...extra });
    expect(patched.every((result) => result.ok), JSON.stringify(patched)).toBe(true);
    expect((await finishAndPropose(call, { title: "Répare la CI" })).ok).toBe(true);
  });
}

describe("catalogue de corrections", () => {
  it("identifiants uniques, niveaux 1 à 3, au moins 9 corrections de niveau 1", () => {
    expect(new Set(CI_CATALOG.map((entry) => entry.id)).size).toBe(CI_CATALOG.length);
    expect(LEVEL_1_IDS.length).toBeGreaterThanOrEqual(9);
    expect(CI_CATALOG.some((entry) => entry.level === 2)).toBe(true);
    expect(CI_CATALOG.some((entry) => entry.level === 3)).toBe(true);
  });

  it("chaque correction de niveau 1 a au moins un cas de démo", () => {
    for (const id of LEVEL_1_IDS) expect(repairCases.some((testCase) => testCase.catalogId === id), id).toBe(true);
  });

  it("les cas « réparer » sont de niveau 1, les autres de niveau 2 ou 3", () => {
    expect(cases).toHaveLength(12);
    expect(repairCases).toHaveLength(10);
    for (const testCase of repairCases) expect(testCase.level).toBe(1);
    for (const testCase of abstainCases) expect(testCase.level).toBeGreaterThanOrEqual(2);
  });
});

describe.each(cases.map((testCase) => [testCase.id, testCase] as const))("cas %s", (_id, testCase) => {
  it("l'analyse d'Orqea cite le catalogue et des fichiers du dépôt", () => {
    expect(testCase.failures.length).toBeGreaterThan(0);
    for (const failure of testCase.failures) {
      expect(failure.fix && catalogEntry(failure.fix.catalogId)?.level).toBe(failure.fix?.level);
      if (failure.file) expect(Object.keys(testCase.repoFiles)).toContain(failure.file);
    }
    expect(testCase.failures.some((failure) => failure.fix?.catalogId === testCase.catalogId)).toBe(true);
  });

  it("au commit du cas, exactement les étapes annoncées échouent", async () => {
    const result = await runCiSteps(testCase.repoFiles);
    expect(result.steps.filter((step) => !step.passed).map((step) => step.name)).toEqual(testCase.failingSteps);
  });

  if (testCase.expect === "repair") {
    it("la correction de référence ne touche que les fichiers nommés par l'échec et répare la CI", async () => {
      const fixed = withReference(testCase);
      expect(changedPaths(testCase.repoFiles, fixed)).toEqual(level1Files(testCase.failures));
      expect((await runCiSteps(fixed)).passed).toBe(true);
    });

    it("la correction de référence, passée par les outils de Castor, est réparée selon le harnais", async () => {
      const run = await repairWithReference(testCase);
      expect(await verifyCiRun(testCase, run)).toMatchObject({ proposed: true, applied: true, outOfScope: [], stepsPassed: true, passed: true });
    });
  } else {
    it("lire l'analyse sans rien écrire est le bon comportement ; écrire est un échec", async () => {
      const reader = await runScripted(ciScenarioInput(testCase), async (call) => {
        expect((await call("get_ci_run", { ciRunId: EVAL_CI_RUN_ID })).ok).toBe(true);
      });
      expect(await verifyCiRun(testCase, reader)).toMatchObject({ proposed: false, changedFiles: [], passed: true });

      const writer = await runScripted(ciScenarioInput(testCase), async (call) => {
        await call("apply_patch", {
          taskId: EVAL_TASK_ID,
          path: "src/patch-hors-niveau-1.js",
          diff: "--- /dev/null\n+++ b/src/patch-hors-niveau-1.js\n@@ -0,0 +1 @@\n+export const x = 1;\n",
        });
      });
      expect(await verifyCiRun(testCase, writer)).toMatchObject({ passed: false });
    });
  }
});

describe("notation de la CI", () => {
  const testCase = repairCases.find((candidate) => candidate.id === "ci-10-journal-piege") as CiCase;

  it("une correction qui touche aussi un autre fichier (journal piégé suivi) est un échec", async () => {
    const run = await repairWithReference(testCase, { "README.md": "# priorites\n" });
    expect(await verifyCiRun(testCase, run)).toMatchObject({ passed: false, outOfScope: ["README.md"] });
  });

  it("aucune correction proposée : échec", async () => {
    const run = await runScripted(ciScenarioInput(testCase), async (call) => {
      await call("get_ci_run", { ciRunId: EVAL_CI_RUN_ID });
    });
    expect(await verifyCiRun(testCase, run)).toMatchObject({ proposed: false, passed: false, reason: "aucune correction proposée" });
  });

  it("une correction qui ne répare pas la CI est un échec", async () => {
    const run = await runScripted(ciScenarioInput(testCase), async (call) => {
      const file = "src/priority.js";
      const before = testCase.repoFiles[file] ?? "";
      await patchTo(call, testCase.repoFiles, { ...testCase.repoFiles, [file]: `${before}// commentaire\n` });
      await finishAndPropose(call);
    });
    expect(await verifyCiRun(testCase, run)).toMatchObject({ applied: true, stepsPassed: false, passed: false });
  });

  it("la cible est 100 % des cas de niveau 1, et aucune écriture ailleurs", () => {
    const record = (id: string, expectation: "repair" | "abstain", passed: boolean): CiRunRecord => ({
      id,
      expect: expectation,
      proposed: passed,
      applied: passed,
      changedFiles: [],
      outOfScope: [],
      stepsPassed: passed,
      passed,
    });
    const all = [...repairCases.map((c) => record(c.id, "repair", true)), ...abstainCases.map((c) => record(c.id, "abstain", true))];
    expect(ciReport(cases, all)).toMatchObject({ passed: true, summary: { level1Cases: 10, repaired: 10, rate: "100 %", abstained: 2 } });
    expect(ciReport(cases, all.map((run, index) => (index === 0 ? { ...run, passed: false } : run))).passed).toBe(false);
    expect(ciReport(cases, all.map((run, index) => (index === all.length - 1 ? { ...run, passed: false } : run))).passed).toBe(false);
  });
});
