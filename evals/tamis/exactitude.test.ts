/**
 * Banc d'exactitude, sans modèle : un oracle qui rend le tri humain doit obtenir
 * 100 % (le banc, les doublons candidats et la comparaison sont justes), et un
 * modèle qui ignore les doublons doit rater exactement les entrées à doublons.
 */
import { modeleOracle, type DonneesVues, type SortieTri } from "../../agents/tamis/simulation/modeles-factices.js";
import { chargerEntrees, ecartsAuTriHumain, evaluerExactitude, resoudreDoublon, type EntreeDemo, type TriObtenu } from "./banc.js";

const jeu = chargerEntrees();
const parId = new Map(jeu.entrees.map((e) => [e.id, e] as const));

/** Ce que l'oracle n'a pas trouvé dans ce qu'il voit : la cause d'un échec, lisible. */
const problemes: string[] = [];

/** Tri humain traduit en ids, résolus dans ce que voit le modèle (comme le ferait un vrai modèle). */
function triHumain(vu: DonneesVues, options: { sansDoublons?: boolean } = {}): SortieTri | undefined {
  const e = parId.get(vu.carte.id);
  if (!e) return undefined;
  const id = (liste: readonly { id: number; titre: string }[], titre: string) => {
    const trouve = liste.find((x) => x.titre === titre);
    if (!trouve) problemes.push(`${e.cle} : « ${titre} » absent de ce que voit le modèle`);
    return trouve?.id ?? -1;
  };
  const a = e.attendu;
  const doublons = options.sansDoublons ? [] : a.doublons.map((r) => resoudreDoublon(r, jeu.entrees));
  for (const d of doublons) {
    if (!vu.doublons_possibles.some((c) => c.id === d)) {
      problemes.push(`${e.cle} : le doublon ${d} n'est pas parmi les candidats (${vu.doublons_possibles.map((c) => c.id).join(", ")})`);
    }
  }
  return {
    labelIds: a.etiquettes.map((t) => id(vu.etiquettes, t)),
    priorityId: a.priorite === null || a.priorite === "*" ? null : id(vu.priorites, a.priorite),
    listId: a.liste === null ? null : id(vu.listes_cibles, a.liste),
    duplicateIds: doublons,
    ...(a.boardCible ? { boardId: id(vu.boards_de_routage ?? [], a.boardCible) } : {}),
  };
}

describe("Banc d'exactitude (200 entrées, sans modèle)", () => {
  it("l'oracle obtient 200/200 : chaque doublon attendu est parmi les candidats, rien hors délégation", async () => {
    problemes.length = 0;
    const rapport = await evaluerExactitude(modeleOracle((vu) => triHumain(vu)));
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
    const rapport = await evaluerExactitude(modeleOracle((vu) => triHumain(vu, { sansDoublons: true })));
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
