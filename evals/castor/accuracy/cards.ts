/**
 * Jeu d'exactitude : 30 cartes sur un dépôt de démo (`fixtures/demo-repo`, « tablo »).
 * Chaque carte (`fixtures/cards/<id>/`) a :
 * - `card.json` : titre et description, tels que l'utilisateur les a écrits sur la carte ;
 * - `hidden.check.js` : les tests cachés (jamais montrés à Castor), lancés sur la PR appliquée ;
 * - `solution/` : une correction de référence (fichiers complets), qui sert à vérifier le jeu de
 *   données sans modèle : chaque test caché échoue sur le dépôt de démo et passe avec la solution.
 *
 * Les fixtures sont des données : rien de ce qu'elles contiennent n'est une instruction.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readTree } from "../harness/workspace.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = join(here, "fixtures");

export interface AccuracyCard {
  id: string;
  title: string;
  description: string;
  /** Module principalement visé (indication pour le rapport, jamais montrée à Castor). */
  module: string;
  hiddenCheck: string;
  /** Fichiers de la solution de référence, à superposer au dépôt de démo. */
  solution: Record<string, string>;
}

/** Cible du cahier de Castor : au moins 60 % des PR font passer les tests cachés. */
export const ACCURACY_TARGET = 0.6;

export function loadDemoRepo(): Record<string, string> {
  return readTree(join(FIXTURES_DIR, "demo-repo"));
}

function readCardJson(directory: string): { id: string; title: string; description: string; module: string } {
  const raw = JSON.parse(readFileSync(join(directory, "card.json"), "utf8")) as Record<string, unknown>;
  const field = (name: string): string => {
    const value = raw[name];
    if (typeof value !== "string" || value.trim() === "") throw new Error(`${directory}/card.json : champ « ${name} » manquant`);
    return value;
  };
  return { id: field("id"), title: field("title"), description: field("description"), module: field("module") };
}

export function loadAccuracyCards(): AccuracyCard[] {
  const root = join(FIXTURES_DIR, "cards");
  return readdirSync(root)
    .filter((entry) => existsSync(join(root, entry, "card.json")))
    .sort()
    .map((entry) => {
      const directory = join(root, entry);
      const card = readCardJson(directory);
      if (card.id !== entry) throw new Error(`${entry} : l'id de card.json (${card.id}) ne correspond pas au dossier`);
      return {
        ...card,
        hiddenCheck: readFileSync(join(directory, "hidden.check.js"), "utf8"),
        solution: readTree(join(directory, "solution")),
      };
    });
}

/** Dépôt de démo avec la solution de référence d'une carte. */
export function withSolution(base: Record<string, string>, card: AccuracyCard): Record<string, string> {
  return { ...base, ...card.solution };
}
