/**
 * Lanceur de l'eval avec modèle (`npm run eval:tamis`), éprouvé sans réseau : sans
 * clé il s'efface (code 0), avec un faux modèle il mesure et rend le bon code.
 */
import type { ModelProvider } from "@pod/core";
import { describe, expect, it } from "vitest";
import { oracleDuJeu } from "../../../../evals/tamis/banc.ts";
import { lancer, lireOptions, surveillerModele, type ModeleEval } from "../../../../evals/tamis/executer.ts";
import { modeleMuet } from "../simulation/modeles-factices.ts";

function sortie() {
  const lignes: string[] = [];
  return { lignes, ecrire: (l: string) => lignes.push(l), texte: () => lignes.join("\n") };
}

const fabrique = (modele: ModelProvider, fatale?: string) => async (): Promise<ModeleEval> => ({
  ...surveillerModele(modele, "faux-modele"),
  erreurFatale: () => fatale,
});

describe("npm run eval:tamis", () => {
  it("sans clé : ignorée, code 0, et dit pourquoi", async () => {
    const s = sortie();
    expect(await lancer([], {}, { ecrire: s.ecrire })).toBe(0);
    expect(s.texte()).toContain("ignorée : ANTHROPIC_API_KEY absente");
    expect(s.texte()).toContain("npm run eval:tamis");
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
    // Sous vitest (`npm run eval:tamis`), les mêmes options passent par des variables.
    expect(
      lireOptions([], { TAMIS_EVAL_LIMITE: "20", TAMIS_EVAL_REJEUX: "2", TAMIS_EVAL_SEULEMENT: "exactitude", TAMIS_EVAL_JSON: "r.json" }),
    ).toMatchObject({ limite: 20, rejeux: 2, seulement: "exactitude", json: "r.json" });
    expect(lireOptions(["--limite", "5"], { TAMIS_EVAL_LIMITE: "20" })).toMatchObject({ limite: 5 });
    const s = sortie();
    expect(await lancer(["--limite", "abc"], { ANTHROPIC_API_KEY: "x" }, { ecrire: s.ecrire })).toBe(2);
    expect(await lancer([], { TAMIS_EVAL_EFFORT: "extreme" }, { ecrire: s.ecrire })).toBe(2);
    expect(await lancer([], { TAMIS_EVAL_SEULEMENT: "tout" }, { ecrire: s.ecrire })).toBe(2);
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
