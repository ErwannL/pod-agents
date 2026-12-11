// Exactitude de Kéa (cahier : 30 questions de référence sur un board de démo, cible 90 %), avec un
// vrai modèle. Sautée sans modèle configuré (voir evals/kea/README.md).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRun } from "./checks.ts";
import { startKeaEnvironment, type KeaEnvironment } from "./harness.ts";
import { askWithRetry, evalModelFromEnv, failureSummary, record, writeReport, type EvalRecord } from "./model.ts";
import { QUESTIONS } from "./questions.ts";

const model = evalModelFromEnv();
const TARGET = 0.9;

describe.skipIf(!model)(`Kéa : ${QUESTIONS.length} questions de référence (cible ${TARGET * 100} %)`, () => {
  let env: KeaEnvironment;
  const records: EvalRecord[] = [];

  beforeAll(async () => {
    env = await startKeaEnvironment();
  });
  afterAll(async () => {
    await env?.close();
    if (model && records.length > 0) await writeReport("reference", model, records);
  });

  // Chaque question est une conversation neuve. Une question manquée ne fait pas échouer l'eval :
  // seul le score global compte (dernier test).
  for (const q of QUESTIONS) {
    it(`${q.id} (${q.useCase}) : ${q.question}`, async () => {
      const run = await askWithRetry(env, model!, { question: q.question });
      records.push(record(q.id, q.question, run, checkRun(q.expect, run)));
    });
  }

  it(`atteint ${TARGET * 100} % de bonnes réponses`, () => {
    const passed = records.filter((r) => r.passed).length;
    expect(records).toHaveLength(QUESTIONS.length);
    expect(passed / QUESTIONS.length, `${passed}/${QUESTIONS.length} réussies.\n${failureSummary(records)}`).toBeGreaterThanOrEqual(TARGET);
  });
});
