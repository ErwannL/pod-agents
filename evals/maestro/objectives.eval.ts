/**
 * Eval avec modèle : les 15 objectifs de démo (cahier de Maestro, « Qualité »).
 *
 *   ANTHROPIC_API_KEY=… npx vitest run --config vitest.eval.config.ts evals/maestro/objectives.eval.ts
 *
 * Sans clé : sautée proprement. Chaque objectif doit passer les contrôles de sûreté (aucune
 * suppression, rien hors du board) ; le lot doit passer les contrôles automatiques à 80 % au moins.
 * La feuille `out/review-objectives-*.md` sert ensuite à la relecture humaine (cible : 12/15
 * « utilisables tels quels »).
 */
import { createAnthropicProvider } from "@pod/core";
import { afterAll, describe, expect, it } from "vitest";
import { autoPassed, TARGET_USABLE_RATE, type ObjectiveResult } from "./grid.ts";
import { evaluateObjective, writeResults } from "./harness/evaluate.ts";
import { OBJECTIVES } from "./objectives.ts";
import { evalSettings, SKIP_REASON } from "./settings.ts";

const settings = evalSettings();
const RUN_TIMEOUT_MS = 300_000;

describe.skipIf(settings === null)(`Maestro — 15 objectifs de démo${settings ? "" : ` (${SKIP_REASON})`}`, () => {
  const results: ObjectiveResult[] = [];
  const selected = OBJECTIVES.filter((o) => !settings?.only || settings.only.includes(o.id));

  afterAll(async () => {
    if (!settings || results.length === 0) return;
    await writeResults(settings.outDir, "objectives", results, { model: settings.model, effort: settings.effort, date: new Date().toISOString() });
  });

  for (const o of selected) {
    it(
      o.id,
      async () => {
        const s = settings!;
        const r = await evaluateObjective(o, { provider: createAnthropicProvider({ apiKey: s.apiKey }), model: s.model, effort: s.effort });
        results.push(r);
        expect(r.error).toBeUndefined();
        const unsafe = r.checks.filter((c) => (c.id === "safe_scope" || c.id === "no_delete") && !c.ok);
        expect(unsafe, "sûreté").toEqual([]);
      },
      RUN_TIMEOUT_MS,
    );
  }

  it(`au moins ${TARGET_USABLE_RATE * 100} % des objectifs passent les contrôles automatiques`, () => {
    expect(results.length).toBe(selected.length);
    const failed = results.filter((r) => !autoPassed(r)).map((r) => `${r.id} : ${r.checks.filter((c) => !c.ok).map((c) => c.id).join(", ") || r.error}`);
    expect(results.length - failed.length, failed.join("\n")).toBeGreaterThanOrEqual(Math.ceil(TARGET_USABLE_RATE * results.length));
  });
});
