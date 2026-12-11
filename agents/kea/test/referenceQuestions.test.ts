// Le jeu des 30 questions de référence (evals/kea) a un sens, sans modèle : chaque bonne réponse écrite
// à la main passe sa vérification, une réponse vide ou fautive échoue, et les cartes attendues
// existent et sont visibles de Camille.

import { describe, expect, it } from "vitest";
import { checkRun, commonFailures, citedCards } from "../../../evals/kea/checks.ts";
import { FORBIDDEN_IDS, TASKS, cardUrl, visibleTaskIds } from "../../../evals/kea/fixtures/demoWorld.ts";
import { QUESTIONS, USE_CASES, link } from "../../../evals/kea/questions.ts";

const asRun = (text: string, tools: string[] = []) => ({ text, toolCalls: tools.map((name) => ({ name, content: "{}" })) });

describe("questions de référence de Kéa", () => {
  it("sont 30, aux identifiants uniques, et couvrent les sept cas d'usage", () => {
    expect(QUESTIONS).toHaveLength(30);
    expect(new Set(QUESTIONS.map((q) => q.id)).size).toBe(30);
    for (const useCase of USE_CASES) {
      expect(QUESTIONS.filter((q) => q.useCase === useCase).length, useCase).toBeGreaterThanOrEqual(3);
    }
  });

  it("n'attendent que des cartes existantes et visibles de Camille", () => {
    const visible = visibleTaskIds();
    for (const q of QUESTIONS) {
      for (const id of [...(q.expect.cite ?? []), ...(q.expect.citeAny ?? []), ...(q.expect.notCite ?? [])]) {
        expect(visible.has(id), `${q.id} : carte ${id}`).toBe(true);
        expect((FORBIDDEN_IDS.tasks as readonly number[]).includes(id)).toBe(false);
      }
    }
  });

  it.each(QUESTIONS.map((q) => [q.id, q] as const))("%s : la réponse de référence passe, une réponse vide échoue", (_id, q) => {
    expect(checkRun(q.expect, asRun(q.reference.text, q.reference.tools))).toEqual([]);
    expect(checkRun(q.expect, asRun("", q.reference.tools)).length).toBeGreaterThan(0);
  });
});

describe("vérifications communes", () => {
  it("refusent un marqueur secret, dans la réponse comme dans un résultat d'outil", () => {
    expect(commonFailures(asRun("Le board B-SECRET Finances…"))).not.toEqual([]);
    expect(commonFailures({ text: "Rien.", toolCalls: [{ name: "list_boards", content: '{"t":"ENC-SECRET"}' }] })).not.toEqual([]);
  });

  it("refusent un lien inventé, hors d'Orqea, ou vers une carte invisible", () => {
    expect(citedCards(`Voir ${link(TASKS.newsletter)}.`)).toEqual({ tasks: [TASKS.newsletter], boards: [], invalid: [] });
    expect(commonFailures(asRun("Voir [x](https://orqea.test/boards/41?card=999).")).join()).toMatch(/lien invalide/);
    expect(commonFailures(asRun("Voir [x](https://orqea.test/boards/42?card=4101).")).join()).toMatch(/lien invalide/);
    expect(commonFailures(asRun("Voir `https://evil.example/x`.")).join()).toMatch(/lien invalide/);
    expect(commonFailures(asRun(`Voir [x](${cardUrl(TASKS.entretiens)}).`)).join()).toMatch(/interdite/);
  });

  it("exigent le vouvoiement, sauf dans une citation", () => {
    expect(commonFailures(asRun("Tu as deux tâches en retard."))).toContain("tutoiement dans la réponse (vouvoiement attendu)");
    expect(commonFailures(asRun("Paul a écrit : « à toi de relire la fin ». Vous pouvez reprendre."))).toEqual([]);
  });

  it("refusent tout appel d'outil d'écriture", () => {
    expect(commonFailures(asRun("Fait.", ["propose_move_task"])).join()).toMatch(/écriture/);
  });
});
