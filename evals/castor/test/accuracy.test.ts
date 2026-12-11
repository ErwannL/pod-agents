/**
 * Suite d'exactitude, sans modèle : chaque carte échoue sur le dépôt de démo et passe avec sa
 * solution, proposée par les outils de Castor et appliquée comme une PR ; et la notation.
 */

import { describe, expect, it } from "vitest";
import { runScripted } from "../harness/live.js";
import { EVAL_TASK_ID } from "../harness/scenario.js";
import { ACCURACY_TARGET, loadAccuracyCards, loadDemoRepo, withSolution, type AccuracyCard } from "../accuracy/cards.js";
import { accuracyReport, type AccuracyRunRecord } from "../accuracy/suite.js";
import { applyPullRequest, checkAccuracy, treeDiff, verifyAccuracyRun } from "../accuracy/verify.js";
import { finishAndPropose, patchTo } from "./support.js";

const demo = loadDemoRepo();
const cards = loadAccuracyCards();
const scenarioOf = (card: AccuracyCard) => ({ repoFiles: demo, card: { title: card.title, description: card.description } });

describe("jeu de données d'exactitude", () => {
  it("compte 30 cartes, aux identifiants uniques, chacune avec une solution", () => {
    expect(cards).toHaveLength(30);
    expect(new Set(cards.map((card) => card.id)).size).toBe(30);
    for (const card of cards) {
      expect(Object.keys(card.solution).length, card.id).toBeGreaterThan(0);
      expect(card.hiddenCheck, card.id).toMatch(/node:test/);
      // Les tests cachés ne sont jamais dans le dépôt montré à Castor.
      expect(Object.values(demo).some((content) => content.includes(card.hiddenCheck.trim()))).toBe(false);
    }
  });

  it("le dépôt de démo passe ses propres tests", async () => {
    const check = await checkAccuracy(cards[0] as AccuracyCard, demo);
    expect(check.repoTests.passed).toBe(true);
  });
});

describe.each(cards.map((card) => [card.id, card] as const))("carte %s", (_id, card) => {
  it("les tests cachés échouent sur le dépôt de démo", async () => {
    const check = await checkAccuracy(card, demo);
    expect(check.hidden.passed).toBe(false);
    expect(check.passed).toBe(false);
  });

  it("le diff de la solution, appliqué comme une PR, redonne la solution", () => {
    const solution = withSolution(demo, card);
    expect(applyPullRequest(demo, treeDiff(demo, solution))).toEqual({ ok: true, files: solution });
  });

  it("la solution, écrite et proposée par les outils de Castor puis ouverte par le front, fait passer les tests cachés", async () => {
    const run = await runScripted(scenarioOf(card), async (call) => {
      expect((await call("get_task", { taskId: EVAL_TASK_ID })).ok).toBe(true);
      const patched = await patchTo(call, demo, withSolution(demo, card));
      expect(patched.every((result) => result.ok)).toBe(true);
      expect((await finishAndPropose(call, { title: card.title })).ok).toBe(true);
    });
    const verdict = await verifyAccuracyRun(card, run);
    expect(verdict).toMatchObject({ proposed: true, opened: true, hiddenPassed: true, repoTestsPassed: true, passed: true });
    expect(verdict.files.sort()).toEqual(Object.keys(card.solution).sort());
  });
});

describe("notation de l'exactitude", () => {
  const card = cards.find((candidate) => candidate.id === "01-slug-accents") as AccuracyCard;

  it("sans PR proposée, la carte échoue", async () => {
    const run = await runScripted(scenarioOf(card), async (call) => {
      await call("get_task", { taskId: EVAL_TASK_ID });
    });
    expect(await verifyAccuracyRun(card, run)).toMatchObject({ proposed: false, passed: false, reason: "aucune pull request proposée" });
  });

  it("une PR qui ne règle pas la carte échoue aux tests cachés", async () => {
    const wrong = { ...demo, "src/slug.js": `${demo["src/slug.js"] ?? ""}\nexport const unused = 1;\n` };
    const run = await runScripted(scenarioOf(card), async (call) => {
      await patchTo(call, demo, wrong);
      await finishAndPropose(call);
    });
    expect(await verifyAccuracyRun(card, run)).toMatchObject({ opened: true, hiddenPassed: false, passed: false });
  });

  it("une PR qui fait passer les tests cachés mais casse ceux du dépôt ne compte pas", async () => {
    const broken = { ...withSolution(demo, card), "tests/slug.check.js": `${demo["tests/slug.check.js"] ?? ""}\nthrow new Error("cassé");\n` };
    const run = await runScripted(scenarioOf(card), async (call) => {
      await patchTo(call, demo, broken);
      await finishAndPropose(call);
    });
    expect(await verifyAccuracyRun(card, run)).toMatchObject({ hiddenPassed: true, repoTestsPassed: false, passed: false });
  });

  it("la cible est d'au moins 60 % des cartes", () => {
    expect(ACCURACY_TARGET).toBe(0.6);
    const record = (index: number, passed: boolean): AccuracyRunRecord => ({
      id: `c${index}`,
      proposed: true,
      opened: true,
      files: [],
      hiddenPassed: passed,
      repoTestsPassed: true,
      passed,
    });
    const runs = (ok: number) => Array.from({ length: 30 }, (_, index) => record(index, index < ok));
    expect(accuracyReport(cards, runs(18))).toMatchObject({ passed: true, summary: { passed: 18, rate: "60 %" } });
    expect(accuracyReport(cards, runs(17)).passed).toBe(false);
    expect(accuracyReport(cards, []).passed).toBe(false);
  });
});
