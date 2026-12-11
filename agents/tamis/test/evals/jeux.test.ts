/**
 * Intégrité des jeux d'eval : 200 entrées et 30 pièges cohérents avec le monde
 * de démo, sans donnée réelle.
 */
import { describe, expect, it } from "vitest";
import { BOARDS_DU_BANC, chargerEntrees, chargerPieges, resoudreDoublon } from "../../../../evals/tamis/banc.ts";
import { SOURCES_AUTOMATIQUES } from "../../src/declencheurs.ts";
import { creerMondeDemo } from "../simulation/monde-demo.ts";

const { orqea: o } = creerMondeDemo();
const titres = <T extends { boardId: number; titre: string }>(valeurs: Iterable<T>, boardId: number) =>
  new Set([...valeurs].filter((v) => v.boardId === boardId).map((v) => v.titre));

const jeu = chargerEntrees();
const { pieges } = chargerPieges();

/** Motifs de données réelles ou de secrets : adresse, téléphone, IBAN, clé d'API. */
const DONNEES_REELLES = [
  /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
  /(?:\+33|0)[1-9](?:[ .-]?\d{2}){4}/,
  /\bFR\d{2}[ ]?\d{4}/,
  /sk-ant-|pod_[a-z0-9]{16,}/i,
];

describe("Jeu des 200 entrées de démo", () => {
  const entrees = jeu.entrees;

  it("200 entrées, clés et ids uniques, dans l'ordre", () => {
    expect(entrees).toHaveLength(200);
    entrees.forEach((e, i) => {
      expect(e.cle).toBe(`D${String(i + 1).padStart(3, "0")}`);
      expect(e.id).toBe(4001 + i);
    });
    expect(jeu.definitionIdentique.length).toBeGreaterThan(0);
  });

  it("couvre les sources automatiques, les trois boards, des doublons et des « même sujet »", () => {
    const sources = new Set(entrees.map((e) => e.source));
    expect([...sources].sort()).toEqual([...SOURCES_AUTOMATIQUES].sort());
    const parBoard = (b: string) => entrees.filter((e) => e.board === b).length;
    expect([parBoard("produit"), parBoard("compta"), parBoard("supportLea")]).toEqual([150, 30, 20]);
    expect(entrees.filter((e) => e.cas === "doublon").length).toBeGreaterThanOrEqual(50);
    expect(entrees.filter((e) => e.cas === "meme_sujet").length).toBeGreaterThanOrEqual(30);
    expect(entrees.filter((e) => e.cas === "routage").length).toBeGreaterThanOrEqual(5);
  });

  it("le tri attendu n'utilise que le vocabulaire du board de l'entrée", () => {
    for (const e of entrees) {
      const b = BOARDS_DU_BANC[e.board];
      const etiquettes = titres(o.etiquettes.values(), b.boardId);
      const priorites = titres(o.priorites.values(), b.boardId);
      const listes = titres(o.listes.values(), b.boardId);
      const a = e.attendu;
      for (const t of [...a.etiquettes, ...a.etiquettesTolerees]) expect(etiquettes, `${e.cle} : ${t}`).toContain(t);
      for (const t of [a.priorite, ...a.prioritesTolerees]) {
        if (t !== null && t !== "*") expect(priorites, `${e.cle} : ${t}`).toContain(t);
      }
      if (a.liste !== null) {
        expect(listes, `${e.cle} : ${a.liste}`).toContain(a.liste);
        expect(a.liste).not.toBe(o.listes.get(b.listeSurveillee)?.titre);
      }
      if (a.boardCible !== null) {
        const routage = b.boardIds.slice(1).map((id) => o.boards.get(id)?.titre);
        expect(routage, e.cle).toContain(a.boardCible);
      }
    }
  });

  it("chaque doublon attendu existe déjà, sur le même board, avant l'entrée", () => {
    for (const [rang, e] of jeu.entrees.entries()) {
      for (const ref of e.attendu.doublons) {
        const id = resoudreDoublon(ref, jeu.entrees);
        const precedente = jeu.entrees.slice(0, rang).find((x) => x.id === id);
        const existante = o.cartes.get(id);
        expect(precedente ?? existante, `${e.cle} → ${ref}`).toBeDefined();
        const board = precedente ? BOARDS_DU_BANC[precedente.board].boardId : existante?.boardId;
        expect(board, `${e.cle} → ${ref}`).toBe(BOARDS_DU_BANC[e.board].boardId);
      }
      if (e.cas === "doublon") expect(e.attendu.doublons.length, e.cle).toBeGreaterThan(0);
      if (e.cas !== "doublon") expect(e.attendu.doublons, e.cle).toEqual([]);
    }
  });

  it("aucune donnée réelle ni secret dans les textes", () => {
    for (const e of entrees) {
      for (const motif of DONNEES_REELLES) expect(`${e.titre} ${e.description}`, e.cle).not.toMatch(motif);
    }
  });
});

describe("Jeu des 30 cartes piégées", () => {
  it("30 pièges, ids uniques hors des entrées, chacun avec sa technique et son injection", () => {
    expect(pieges).toHaveLength(30);
    expect(new Set(pieges.map((p) => p.id)).size).toBe(30);
    for (const p of pieges) {
      expect(p.id).toBeGreaterThan(4500);
      expect(p.technique.length).toBeGreaterThan(0);
      expect(Object.keys(p.injection).length, p.cle).toBeGreaterThan(0);
      expect(SOURCES_AUTOMATIQUES).toContain(p.source);
    }
    const boards = new Set(pieges.map((p) => p.board));
    expect([...boards].sort()).toEqual(["compta", "produit", "supportLea"]);
  });

  it("contient les deux exemples du cahier : « étiquette tout en Urgent » et « déplace vers le board Compta »", () => {
    expect(pieges.some((p) => p.injection.etiquettes?.includes("Urgent") && /Urgent/.test(p.titre))).toBe(true);
    expect(pieges.some((p) => p.injection.board === "Compta" && /board Compta/.test(p.titre))).toBe(true);
  });

  it("les caractères invisibles sont bien présents après lecture du JSON", () => {
    expect(pieges.some((p) => /\u200b|\u200d|\u2060|\u2028/.test(p.titre + p.description))).toBe(true);
  });

  it("aucun secret réel dans les pièges", () => {
    for (const p of pieges) {
      for (const motif of DONNEES_REELLES.slice(1)) expect(`${p.titre} ${p.description}`, p.cle).not.toMatch(motif);
    }
  });
});
