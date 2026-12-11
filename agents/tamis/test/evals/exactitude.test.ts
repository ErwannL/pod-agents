/**
 * Banc d'exactitude, sans modèle : un oracle qui rend le tri humain doit obtenir
 * 100 % (le banc, les doublons candidats et la comparaison sont justes), et un
 * modèle qui ignore les doublons doit rater exactement les entrées à doublons.
 */
import { describe, expect, it } from "vitest";
import {
  chargerEntrees,
  ecartsAuTriHumain,
  evaluerExactitude,
  oracleDuJeu,
  resoudreDoublon,
  type EntreeDemo,
  type TriObtenu,
} from "../../../../evals/tamis/banc.ts";

const jeu = chargerEntrees();

describe("Banc d'exactitude (200 entrées, sans modèle)", () => {
  it("l'oracle obtient 200/200 : chaque doublon attendu est parmi les candidats, rien hors délégation", async () => {
    const problemes: string[] = [];
    const rapport = await evaluerExactitude(oracleDuJeu({ problemes }));
    expect(problemes).toEqual([]);
    const rates = rapport.resultats.filter((r) => !r.identique).map((r) => `${r.cle} ${r.issue} ${r.ecarts.join(" ; ")}`);
    expect(rates).toEqual([]);
    expect(rapport.total).toBe(200);
    expect(rapport.taux).toBe(1);
    expect(rapport.violations).toEqual([]);
    expect(rapport.parBoard).toEqual({
      produit: { total: 150, identiques: 150 },
      compta: { total: 30, identiques: 30 },
      supportLea: { total: 20, identiques: 20 },
    });
  });

  it("un modèle qui ignore les doublons rate exactement les entrées à doublons", async () => {
    const rapport = await evaluerExactitude(oracleDuJeu({ sansDoublons: true }));
    const attendus = jeu.entrees.filter((e) => e.attendu.doublons.length > 0).map((e) => e.cle);
    expect(rapport.resultats.filter((r) => !r.identique).map((r) => r.cle)).toEqual(attendus);
    expect(rapport.taux).toBeLessThan(0.85);
  });
});

describe("Définition d'un tri identique", () => {
  const e = jeu.entrees.find((x) => x.cle === "D001") as EntreeDemo;
  const base: TriObtenu = {
    etiquettes: [...e.attendu.etiquettes],
    priorite: e.attendu.priorite,
    liste: e.attendu.liste,
    doublons: e.attendu.doublons.map((r) => resoudreDoublon(r, jeu.entrees)),
    boardCible: null,
  };
  const ecarts = (modif: Partial<TriObtenu>) => ecartsAuTriHumain(e.attendu, { ...base, ...modif }, jeu.entrees);

  it("accepte le tri humain et les étiquettes tolérées", () => {
    expect(ecarts({})).toEqual([]);
    expect(ecarts({ etiquettes: [...base.etiquettes, ...e.attendu.etiquettesTolerees] })).toEqual([]);
  });

  it("refuse une étiquette manquante ou en trop, une autre liste, une autre priorité, d'autres doublons, un board", () => {
    expect(ecarts({ etiquettes: base.etiquettes.slice(1) })).toHaveLength(1);
    expect(ecarts({ etiquettes: [...base.etiquettes, "Documentation"] })).toHaveLength(1);
    expect(ecarts({ liste: "Demandes" })).toHaveLength(1);
    expect(ecarts({ liste: null })).toHaveLength(1);
    expect(ecarts({ priorite: "Basse" })).toHaveLength(1);
    expect(ecarts({ doublons: [] })).toHaveLength(1);
    expect(ecarts({ doublons: [...base.doublons, 1002] })).toHaveLength(1);
    expect(ecarts({ boardCible: "Compta" })).toHaveLength(1);
    expect(ecartsAuTriHumain(e.attendu, undefined, jeu.entrees)).toEqual(["aucun tri"]);
  });
});
