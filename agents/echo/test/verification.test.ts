import { describe, expect, it } from "vitest";
import { ECHO_MAX_REWRITES, buildRewriteInstruction, buildWarning, decideAfterVerification } from "../src/verification.ts";
import type { VerificationResult } from "../src/verifier/index.ts";

const ok: VerificationResult = { ok: true, issues: [], stats: { numbersChecked: 3, linksChecked: 2, cardsCollected: 2 } };
const ko: VerificationResult = {
  ok: false,
  issues: [
    { code: "unknown_number", message: "Nombre absent des faits collectés : 9" },
    { code: "foreign_link", message: "Lien hors du domaine d'Orqea : https://evil.example/x" },
  ],
  stats: { numbersChecked: 3, linksChecked: 2, cardsCollected: 2 },
};

describe("politique en cas d'échec de la vérification", () => {
  it("accepte un texte vérifié", () => {
    expect(decideAfterVerification({ result: ok, rewritesDone: 0, trigger: "chat" })).toEqual({ action: "accept" });
  });

  it("demande une seule réécriture, avec la liste exacte des écarts", () => {
    expect(ECHO_MAX_REWRITES).toBe(1);
    const decision = decideAfterVerification({ result: ko, rewritesDone: 0, trigger: "chat" });
    expect(decision.action).toBe("rewrite");
    if (decision.action !== "rewrite") return;
    expect(decision.instruction).toContain("1. Nombre absent des faits collectés : 9");
    expect(decision.instruction).toContain("2. Lien hors du domaine d'Orqea : https://evil.example/x");
    expect(decision.instruction).toContain("sans appeler d'outil");
  });

  it("à la demande, affiche ensuite le texte avec un avertissement", () => {
    const decision = decideAfterVerification({ result: ko, rewritesDone: 1, trigger: "chat" });
    expect(decision).toEqual({ action: "show_with_warning", warning: buildWarning(ko.issues) });
    expect(buildWarning(ko.issues)).toMatch(/^Écho n'a pas pu vérifier 2 points de ce texte/);
  });

  it("en différé, ne dépose rien et garde l'avertissement pour l'auteur", () => {
    const decision = decideAfterVerification({ result: ko, rewritesDone: 1, trigger: "schedule" });
    expect(decision.action).toBe("withhold");
  });

  it("borne la liste des écarts affichés", () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ code: "unknown_number" as const, message: `Nombre ${i}` }));
    const instruction = buildRewriteInstruction(many);
    expect(instruction).toContain("12. Nombre 11");
    expect(instruction).not.toContain("13. Nombre 12");
    expect(instruction).toContain("… et 3 autre(s).");
  });
});
