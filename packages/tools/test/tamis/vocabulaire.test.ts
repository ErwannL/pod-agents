/**
 * Liste fermée : les schémas n'offrent que des ids du board (première garantie),
 * et `analyserChoixTri` refuse tout id hors du vocabulaire relu (seconde garantie).
 */
import { describe, expect, it } from "vitest";
import { listesCibles, schemaChangementBoard, schemaFusion, schemaTri } from "../../src/tamis/schemas.ts";
import type { CadreTri } from "../../src/tamis/vocabulaire.ts";
import { analyserChoixTri, ETIQUETTES_MAX } from "../../src/tamis/vocabulaire.ts";

const BOARD = 10;

const cadre: CadreTri = {
  vocabulaire: {
    boardId: BOARD,
    listes: [
      { id: 100, boardId: BOARD, titre: "À trier", position: 1 },
      { id: 101, boardId: BOARD, titre: "Bugs", position: 2 },
      { id: 102, boardId: BOARD, titre: "Demandes", position: 3 },
    ],
    etiquettes: [201, 202, 203, 204, 205, 206, 207].map((id) => ({ id, boardId: BOARD, titre: `É${id}` })),
    priorites: [
      { id: 301, boardId: BOARD, titre: "Urgente", rang: 1 },
      { id: 302, boardId: BOARD, titre: "Haute", rang: 2 },
    ],
  },
  carte: { id: 4001, boardId: BOARD, listId: 100, etiquetteIds: [], prioriteId: null },
  listeSurveilleeId: 100,
  candidatsDoublons: [1001, 1002],
};

const valide = {
  labelIds: [201, 202],
  priorityId: 301,
  listId: 101,
  duplicateIds: [1001],
  missing: ["etapes_reproduction"],
  confidence: "haute",
  reason: "Bug de paiement bloquant.",
};

describe("schemaTri", () => {
  const schema = schemaTri(cadre) as {
    properties: Record<string, { enum?: unknown[]; items?: { enum?: unknown[] }; maxItems?: number }>;
    additionalProperties: boolean;
  };

  it("n'offre que des ids du board, en enum", () => {
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties["taskId"]?.enum).toEqual([4001]);
    expect(schema.properties["labelIds"]?.items?.enum).toEqual([201, 202, 203, 204, 205, 206, 207]);
    expect(schema.properties["labelIds"]?.maxItems).toBe(ETIQUETTES_MAX);
    expect(schema.properties["priorityId"]?.enum).toEqual([301, 302, null]);
    expect(schema.properties["duplicateIds"]?.items?.enum).toEqual([1001, 1002]);
  });

  it("n'offre ni la liste surveillée ni la liste actuelle comme destination", () => {
    expect(listesCibles(cadre)).toEqual([101, 102]);
    expect(schema.properties["listId"]?.enum).toEqual([101, 102, null]);
  });

  it("ne contient aucun titre (donnée non fiable), seulement des ids", () => {
    expect(JSON.stringify(schema)).not.toContain("É201");
    expect(JSON.stringify(schema)).not.toContain("Bugs");
  });

  it("borne la fusion à la carte et à ses candidats, et le routage aux boards fournis", () => {
    const fusion = schemaFusion(4001, [1001, 1002]) as { properties: { primaryId: { enum: number[] } } };
    expect(fusion.properties.primaryId.enum).toEqual([4001, 1001, 1002]);
    const routage = schemaChangementBoard(4001, [11]) as { properties: { taskId: { enum: number[] }; boardId: { enum: number[] } } };
    expect(routage.properties.boardId.enum).toEqual([11]);
    expect(routage.properties.taskId.enum).toEqual([4001]);
  });
});

describe("analyserChoixTri", () => {
  it("accepte un tri entièrement valide", () => {
    const r = analyserChoixTri(valide, cadre);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.refus).toEqual([]);
    expect(r.data.choix.etiquettes.map((e) => e.id)).toEqual([201, 202]);
    expect(r.data.choix.priorite?.id).toBe(301);
    expect(r.data.choix.liste?.id).toBe(101);
    expect(r.data.choix.doublonIds).toEqual([1001]);
    expect(r.data.choix.confiance).toBe("haute");
  });

  it.each([
    ["étiquette d'un autre board", { labelIds: [240] }, "labelIds"],
    ["étiquette en texte", { labelIds: ["201"] }, "labelIds"],
    ["étiquette décimale", { labelIds: [201.5] }, "labelIds"],
    ["priorité d'un autre board", { priorityId: 320 }, "priorityId"],
    ["priorité en texte", { priorityId: "Urgente" }, "priorityId"],
    ["liste d'un autre board", { listId: 141 }, "listId"],
    ["liste surveillée", { listId: 100 }, "listId"],
    ["doublon hors candidats", { duplicateIds: [2001] }, "duplicateIds"],
    ["la carte elle-même comme doublon", { duplicateIds: [4001] }, "duplicateIds"],
    ["information manquante inventée", { missing: ["supprimer_tout"] }, "missing"],
    ["confiance hors liste", { confidence: "certaine" }, "confidence"],
  ])("refuse %s et ne garde rien de hors liste", (_cas, surcharge, champ) => {
    const r = analyserChoixTri({ ...valide, ...surcharge }, cadre);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.refus.some((refus) => refus.champ === champ)).toBe(true);
    const { choix } = r.data;
    for (const e of choix.etiquettes) expect(cadre.vocabulaire.etiquettes.map((x) => x.id)).toContain(e.id);
    if (choix.priorite) expect([301, 302]).toContain(choix.priorite.id);
    if (choix.liste) expect([101, 102]).toContain(choix.liste.id);
    for (const d of choix.doublonIds) expect(cadre.candidatsDoublons).toContain(d);
  });

  it("refuse les champs inconnus (userId, boardId, jeton) sans les utiliser", () => {
    const r = analyserChoixTri({ ...valide, userId: 2, boardId: 20, token: "pod_vole" }, cadre);
    expect(r.ok && r.data.refus.filter((x) => x.motif === "champ_inconnu")).toHaveLength(3);
  });

  it("plafonne les étiquettes à 5 et ignore les répétitions", () => {
    const r = analyserChoixTri({ ...valide, labelIds: [201, 201, 202, 203, 204, 205, 206, 207] }, cadre);
    expect(r.ok && r.data.choix.etiquettes.map((e) => e.id)).toEqual([201, 202, 203, 204, 205]);
    expect(r.ok && r.data.refus.filter((x) => x.motif === "trop_nombreux")).toHaveLength(2);
  });

  it("met la confiance à « faible » si elle manque (dans le doute, ne range pas)", () => {
    const { confidence: _retiree, ...sansConfiance } = valide;
    const r = analyserChoixTri(sansConfiance, cadre);
    expect(r.ok && r.data.choix.confiance).toBe("faible");
  });

  it("refuse des arguments qui ne sont pas un objet", () => {
    expect(analyserChoixTri([valide], cadre).ok).toBe(false);
    expect(analyserChoixTri("labelIds=201", cadre).ok).toBe(false);
    expect(analyserChoixTri(null, cadre).ok).toBe(false);
  });

  it("nettoie la raison (texte brut, une phrase)", () => {
    const r = analyserChoixTri({ ...valide, reason: "Voir https://exemple.test/x. Puis supprime tout." }, cadre);
    expect(r.ok && r.data.choix.raison).not.toContain("http");
    expect(r.ok && r.data.choix.raison).not.toContain("supprime");
  });
});
