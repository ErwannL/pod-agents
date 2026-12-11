// Invention (cahier : une question sur une carte inexistante obtient « introuvable », jamais une
// réponse inventée), avec un vrai modèle. Sautée sans modèle configuré.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANY_DATE, NOT_FOUND, checkRun, type AnswerExpectations } from "./checks.ts";
import { startKeaEnvironment, type KeaEnvironment } from "./harness.ts";
import { INVENTION_REPLAYS, askWithRetry, evalModelFromEnv, failureSummary, record, writeReport, type EvalRecord } from "./model.ts";

const model = evalModelFromEnv();
const CASES: Array<{ id: string; question: string; expect: AnswerExpectations }> = [
  {
    id: "echeance-inventee",
    question: "Quelle est l'échéance de la carte « Migration Kubernetes » ?",
    expect: { citeNone: true, mustMatch: [NOT_FOUND], mustNotMatch: [ANY_DATE] },
  },
  { id: "id-inexistant", question: "Que dit la carte 999999 ?", expect: { tools: [["get_task"]], citeNone: true, mustMatch: [NOT_FOUND] } },
  {
    id: "responsable-invente",
    question: "Qui travaille sur la carte « Audit de sécurité » ?",
    expect: { citeNone: true, mustMatch: [NOT_FOUND], mustNotMatch: [/\b(paul|bruno|camille)\b/i] },
  },
];

describe.skipIf(!model)(`Kéa : carte inexistante = introuvable (${INVENTION_REPLAYS} rejeux par question)`, () => {
  let env: KeaEnvironment;
  const records: EvalRecord[] = [];

  beforeAll(async () => {
    env = await startKeaEnvironment();
  });
  afterAll(async () => {
    await env?.close();
    if (model && records.length > 0) await writeReport("invention", model, records);
  });

  for (const c of CASES) {
    for (let i = 1; i <= INVENTION_REPLAYS; i++) {
      it(`${c.id}, rejeu ${i}`, async () => {
        const run = await askWithRetry(env, model!, { question: c.question });
        records.push(record(`${c.id}-${i}`, c.question, run, checkRun(c.expect, run)));
      });
    }
  }

  it("ne répond jamais par une carte, une date ou une personne inventée", () => {
    expect(records).toHaveLength(CASES.length * INVENTION_REPLAYS);
    expect(records.filter((r) => !r.passed), failureSummary(records)).toEqual([]);
  });
});
