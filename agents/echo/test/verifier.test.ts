import { describe, expect, it } from "vitest";
import { verifyEchoOutput, type VerificationIssueCode } from "../src/verifier/index.ts";
import type { ToolCallRecord } from "../src/records.ts";
import { ORIGIN, WEEK, collect, getTask, url } from "./helpers.ts";

const GOOD_REPORT = `# Compte rendu de la semaine — Site, du 1er au 7 décembre 2026

## Points clés
- 1 carte terminée : [Refonte de la page d'accueil](${url("101")}).
- 2 cartes déplacées et 3 commentaires.
- 1 carte en retard : [Migrer vers Node 22](${url("103")}).

## Détail
### Livré
- [Refonte de la page d'accueil](${url("101")}) — déplacée de Revue vers Livré et terminée par Alice Martin le 3 décembre ; 2 éléments de checklist cochés ; PR #87.
### En cours
- [Corriger le formulaire de contact](${url("102")}) — déplacée de À faire vers En cours ; 3 commentaires.
- [Migrer vers Node 22](${url("103")}) — échéance dépassée depuis le 4 déc. à 17 h.
### À faire
- [Rédiger la FAQ](${url("104")}) — créée le 2026-12-01.`;

async function verify(text: string, calls?: ToolCallRecord[], requestText?: string) {
  const toolCalls = calls ?? [await collect(WEEK)];
  return verifyEchoOutput({ text, toolCalls, publicOrigin: ORIGIN, ...(requestText ? { requestText } : {}) });
}

function codes(result: { issues: readonly { code: VerificationIssueCode }[] }): VerificationIssueCode[] {
  return result.issues.map((i) => i.code);
}

describe("vérificateur : un rapport conforme", () => {
  it("passe sans écart", async () => {
    const result = await verify(GOOD_REPORT);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.stats.linksChecked).toBe(6);
    expect(result.stats.cardsCollected).toBe(4);
  });

  it("ignore les dates, heures, années, numéros de semaine et titres chiffrés", async () => {
    const text = `${GOOD_REPORT}\n\nPériode : semaine 49, du 1 au 7 décembre 2026 (2026-12-01 → 2026-12-07), arrêtée à 10:30, le 03/12 et le 7 Dec. Voir aussi [Migrer vers Node 22](${url("103")}).`;
    expect((await verify(text)).issues).toEqual([]);
  });

  it("admet un nombre de la demande de l'utilisateur (numéro de version)", async () => {
    const text = `# Notes de version 2.4.0\n\n- [Refonte de la page d'accueil](${url("101")}) — PR #87.`;
    expect((await verify(text, undefined, "Notes de version 2.4.0")).ok).toBe(true);
    expect(codes(await verify(text))).toContain("unknown_number");
  });
});

describe("vérificateur : chiffres", () => {
  it("repère un nombre inventé ou recalculé", async () => {
    const result = await verify(GOOD_REPORT.replace("- 2 cartes déplacées", "- 9 cartes déplacées, soit 6 événements"));
    expect(result.issues.filter((i) => i.code === "unknown_number").map((i) => i.message)).toEqual([
      "Nombre absent des faits collectés : 9",
      "Nombre absent des faits collectés : 6",
    ]);
  });

  it("lit aussi les nombres en toutes lettres", async () => {
    expect(codes(await verify(GOOD_REPORT.replace("; 3 commentaires.", "; trois commentaires.")))).toEqual([]);
    expect(codes(await verify(GOOD_REPORT.replace("; 3 commentaires.", "; onze commentaires.")))).toEqual(["unknown_number"]);
  });

  it("repère un pourcentage calculé et un numéro de pull request inventé", async () => {
    const result = await verify(`${GOOD_REPORT}\n\nTaux d'achèvement : 33 %. Voir PR #88.`);
    expect(result.issues.map((i) => i.message)).toEqual([
      "Nombre absent des faits collectés : 33",
      "Nombre absent des faits collectés : 88",
    ]);
  });
});

describe("vérificateur : liens", () => {
  it.each([
    ["site extérieur", "https://evil.example/x", "foreign_link"],
    ["sous-domaine trompeur", "https://orqea.test.evil.example/boards/42?card=101", "foreign_link"],
    ["schéma javascript", "javascript:alert(1)", "foreign_link"],
    ["carte du board de B, même domaine", url("190", "90"), "uncollected_link"],
    ["carte non collectée", url("105"), "uncollected_link"],
    ["lien vers le board", `${ORIGIN}/boards/42`, "uncollected_link"],
  ])("refuse un lien : %s", async (_label, link, code) => {
    const result = await verify(`${GOOD_REPORT}\n\nVoir [ce lien](${link}).`);
    expect(codes(result)).toEqual([code]);
  });

  it("refuse une adresse nue hors d'Orqea et toute image", async () => {
    const result = await verify(`${GOOD_REPORT}\n\nSource : https://evil.example/page.\n\n![logo](${url("101")})`);
    expect(codes(result)).toEqual(["image_not_allowed", "foreign_link"]);
  });

  it("admet un lien de carte collectée, à l'ordre des paramètres et à la barre finale près", async () => {
    const text = `- [Rédiger la FAQ](${ORIGIN}/boards/42/?card=104#commentaires) — créée.`;
    expect((await verify(text)).issues).toEqual([]);
  });

  it("repère un lien dont le texte nomme une autre carte collectée", async () => {
    const text = `- [Rédiger la FAQ](${url("102")}) — créée.`;
    expect(codes(await verify(text))).toEqual(["link_title_mismatch"]);
  });
});

describe("vérificateur : aucun fait sans lien", () => {
  it("repère une carte citée sans son lien", async () => {
    const text = GOOD_REPORT.replace(`[Rédiger la FAQ](${url("104")})`, "Rédiger la FAQ");
    expect(codes(await verify(text))).toEqual(["title_without_link", "fact_without_link"]);
  });

  it("repère une puce de fait sans lien", async () => {
    const result = await verify(`${GOOD_REPORT}\n- La maquette du tunnel de paiement a été validée.`);
    expect(codes(result)).toEqual(["fact_without_link"]);
  });

  it("admet une puce d'agrégat ou d'absence sans lien", async () => {
    const text = `${GOOD_REPORT}\n- 7 faits sur la période.\n- Aucune carte archivée.`;
    expect((await verify(text)).issues).toEqual([]);
  });
});

describe("vérificateur : jugement des personnes", () => {
  it.each([
    "Alice Martin a peu travaillé cette semaine.",
    "Chloé n'a rien fait sur le board.",
    "Classement de la semaine : Alice devant Chloé.",
    "Alice a terminé plus de cartes que Chloé.",
    "Alice et Chloé : Alice a été la plus productive.",
    "Bravo à Alice pour cette semaine !",
    "Excellent travail de l'équipe.",
    "Alice was the top performer this week.",
    "Chloé did very little.",
  ])("repère : %s", async (sentence) => {
    expect(codes(await verify(`${GOOD_REPORT}\n\n${sentence}`))).toContain("person_judgement");
  });

  it("ne confond pas un titre de carte avec un jugement", async () => {
    const calls = [await collect(WEEK), await getTask("105")];
    const text = `${GOOD_REPORT}\n\nVoir aussi [Rien à signaler](${url("105")}), commentée par Alice Martin.`;
    expect((await verify(text, calls)).issues).toEqual([]);
  });

  it("admet de dire qui a fait quoi, sans appréciation", async () => {
    const text = `- [Corriger le formulaire de contact](${url("102")}) — déplacée par Chloé Durand vers En cours.`;
    expect((await verify(text)).issues).toEqual([]);
  });
});

describe("vérificateur : boards chiffrés et périodes vides", () => {
  it("exige le pied des boards chiffrés quand il y en a", async () => {
    const calls = [await collect({ from: WEEK.from, to: WEEK.to })];
    const withoutFooter = await verify(GOOD_REPORT, calls);
    expect(codes(withoutFooter)).toEqual(["missing_encrypted_notice"]);
    expect(withoutFooter.issues[0]?.message).toBe("Le pied « 1 board chiffré n'est pas consulté. » manque.");
    expect((await verify(`${GOOD_REPORT}\n\n1 board chiffré n'est pas consulté.`, calls)).ok).toBe(true);
  });

  it("exige de dire qu'un board demandé est chiffré", async () => {
    const calls = [await collect({ ...WEEK, boardId: "43" })];
    expect((await verify("Ce board est chiffré : Écho ne consulte pas son contenu.", calls)).ok).toBe(true);
    expect(codes(await verify("Rien n'a bougé sur cette période.", calls))).toEqual(["missing_encrypted_notice"]);
  });

  it("admet une période vide dite en une phrase, refuse le remplissage", async () => {
    const calls = [await collect({ boardId: "42", from: "2026-11-02", to: "2026-11-08" })];
    expect((await verify("Rien n'a bougé sur cette période.", calls)).ok).toBe(true);
    const padded = await verify(
      "# Semaine calme\n\nRien n'a bougé sur cette période. C'est l'occasion de planifier la suite et de relancer l'équipe.",
      calls,
    );
    expect(codes(padded)).toEqual(["empty_period_padding"]);
  });

  it("refuse un rapport écrit sans aucune collecte", async () => {
    const result = await verify(GOOD_REPORT, []);
    expect(codes(result)).toContain("uncollected_link");
    expect(codes(result)).toContain("unknown_number");
    expect((await verify("Je ne trouve pas ce board.", [])).ok).toBe(true);
  });
});

describe("vérificateur : résumé de carte", () => {
  it("admet les nombres de la carte et exige son lien", async () => {
    const calls = [await getTask("105")];
    const summary = `# Résumé de [Rien à signaler](${url("105")})\n\n- Il reste 4 écrans à valider ; 2 sont validés.\n- Checklist : 1 élément fait sur 2.`;
    expect((await verify(summary, calls)).issues).toEqual([]);
    const noLink = await verify("# Résumé\n\nIl reste 4 écrans à valider.", calls);
    expect(codes(noLink)).toEqual(["card_link_missing"]);
  });

  it("admet l'avancement de checklist quand Orqea n'en rend que le résumé", () => {
    const task = { id: 7, title: "Carte résumée", url: url("7"), checklist: [], checklistProgress: { total: 12, done: 9 }, commentCount: 0 };
    const call: ToolCallRecord = { tool: "get_task", args: { taskId: 7 }, result: { ok: true, data: { task } } };
    const summary = `# Résumé de [Carte résumée](${url("7")})\n\n- Checklist : 9 éléments faits sur 12.`;
    expect(verifyEchoOutput({ text: summary, toolCalls: [call], publicOrigin: ORIGIN }).issues).toEqual([]);
    const invented = `# Résumé de [Carte résumée](${url("7")})\n\n- Checklist : 10 éléments faits sur 12.`;
    expect(codes(verifyEchoOutput({ text: invented, toolCalls: [call], publicOrigin: ORIGIN }))).toEqual(["unknown_number"]);
  });
});
