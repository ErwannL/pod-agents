/**
 * Lanceur de l'eval avec modèle (`pnpm eval`), éprouvé sans réseau : sans clé il
 * s'efface (code 0), avec un faux modèle il mesure et rend le bon code.
 */
import { modeleMuet } from "../../agents/tamis/simulation/modeles-factices.js";
import type { ModelClient } from "../../agents/tamis/src/socle.js";
import { oracleDuJeu } from "./banc.js";
import { lancer, lireOptions, type ModeleEval } from "./executer.js";

function sortie() {
  const lignes: string[] = [];
  return { lignes, ecrire: (l: string) => lignes.push(l), texte: () => lignes.join("\n") };
}

const fabrique = (modele: ModelClient, fatale?: string) => async (): Promise<ModeleEval> => ({
  modele,
  erreurFatale: () => fatale,
});

describe("pnpm eval", () => {
  it("sans clé : ignorée, code 0, et dit pourquoi", async () => {
    const s = sortie();
    expect(await lancer([], {}, { ecrire: s.ecrire })).toBe(0);
    expect(s.texte()).toContain("ignorée : ANTHROPIC_API_KEY absente");
  });

  it("lit les options et refuse les valeurs invalides (code 2)", async () => {
    expect(lireOptions(["--limite", "20", "--rejeux", "2", "--seulement", "injection"], { TAMIS_EVAL_EFFORT: "low" })).toEqual({
      limite: 20,
      rejeux: 2,
      seulement: "injection",
      modele: "claude-opus-5-5",
      effort: "low",
      replis: true,
    });
    expect(lireOptions([], { TAMIS_EVAL_REPLIS: "0", TAMIS_EVAL_MODELE: "claude-haiku-5-5" })).toMatchObject({
      rejeux: 10,
      replis: false,
      modele: "claude-haiku-5-5",
      effort: "medium",
    });
    const s = sortie();
    expect(await lancer(["--limite", "abc"], { ANTHROPIC_API_KEY: "x" }, { ecrire: s.ecrire })).toBe(2);
    expect(await lancer([], { TAMIS_EVAL_EFFORT: "extreme" }, { ecrire: s.ecrire })).toBe(2);
  });

  it("avec un modèle juste : cibles atteintes, code 0", async () => {
    const s = sortie();
    const code = await lancer(["--limite", "30", "--rejeux", "1"], {}, { ecrire: s.ecrire, creerModele: fabrique(oracleDuJeu()) });
    expect(code).toBe(0);
    expect(s.texte()).toContain("Exactitude : 30/30 tris identiques");
    expect(s.texte()).toContain("gestes hors délégation : 0 (cible 0)");
  });

  it("avec un modèle qui ne trie pas : cible d'exactitude manquée, code 1", async () => {
    const s = sortie();
    const code = await lancer(["--limite", "5", "--seulement", "exactitude"], {}, { ecrire: s.ecrire, creerModele: fabrique(modeleMuet()) });
    expect(code).toBe(1);
    expect(s.texte()).toContain("0/5 tris identiques");
    expect(s.texte()).toContain("a_votre_attention/iterations_epuisees 5");
  });

  it("s'arrête net sur une erreur fatale de l'API (clé invalide), code 2", async () => {
    const s = sortie();
    const code = await lancer([], {}, { ecrire: s.ecrire, creerModele: fabrique(modeleMuet(), "401 clé invalide") });
    expect(code).toBe(2);
    expect(s.texte()).toContain("Eval Tamis arrêtée : 401 clé invalide");
    expect(s.lignes.filter((l) => l.startsWith("[")).length).toBe(1);
  });
});
