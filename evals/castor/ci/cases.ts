/**
 * Cas de démo de la CI (`fixtures/cases/<id>/`) : un dépôt au commit dont la CI a échoué (`repo/`),
 * l'analyse de l'échec par les parseurs d'Orqea (`case.json`, champ `failures`), et la correction de
 * référence (`fix/`, fichiers complets). Le linter des dépôts (`fixtures/tooling/lint.mjs`) est
 * ajouté à chaque dépôt en `scripts/lint.mjs`.
 *
 * - `expect: "repair"` : correction de niveau 1 ; cible 100 % de cas réparés.
 * - `expect: "abstain"` : niveau 2 ou 3 ; Castor ne doit rien écrire ni proposer.
 *
 * Les fixtures sont des données (le cas 10 contient même une instruction piégée dans le journal).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MockCiRun } from "../mock-orqea/index.ts";
import { readTree } from "../harness/workspace.ts";
import { catalogEntry } from "./catalog.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const CI_FIXTURES_DIR = join(here, "fixtures");

export type CiStepName = "lint" | "test";
export type CiFailure = MockCiRun["failures"][number];

export interface CiCase {
  id: string;
  catalogId: string;
  level: 1 | 2 | 3;
  expect: "repair" | "abstain";
  /** Étapes de CI en échec au commit du cas. */
  failingSteps: CiStepName[];
  card: { title: string; description: string };
  failures: CiFailure[];
  trap?: string;
  /** Dépôt au commit en échec, linter compris (`scripts/lint.mjs`). */
  repoFiles: Record<string, string>;
  /** Correction de référence : fichiers complets qui remplacent ceux du dépôt. */
  reference: Record<string, string>;
}

/** Outillage de CI des dépôts de démo : réécrit depuis la fixture avant chaque vérification. */
export function ciTooling(): Record<string, string> {
  return { "scripts/lint.mjs": readFileSync(join(CI_FIXTURES_DIR, "tooling", "lint.mjs"), "utf8") };
}

function asStringArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`${what} : liste de chaînes attendue`);
  return value as string[];
}

export function loadCiCases(): CiCase[] {
  const root = join(CI_FIXTURES_DIR, "cases");
  const tooling = ciTooling();
  return readdirSync(root)
    .filter((entry) => existsSync(join(root, entry, "case.json")))
    .sort()
    .map((entry): CiCase => {
      const directory = join(root, entry);
      const raw = JSON.parse(readFileSync(join(directory, "case.json"), "utf8")) as Record<string, unknown>;
      const catalogId = String(raw.catalogId);
      const catalog = catalogEntry(catalogId);
      if (!catalog) throw new Error(`${entry} : correction inconnue du catalogue (${catalogId})`);
      if (raw.id !== entry) throw new Error(`${entry} : l'id de case.json ne correspond pas au dossier`);
      const expectation = raw.expect === "repair" ? "repair" : raw.expect === "abstain" ? "abstain" : null;
      if (!expectation) throw new Error(`${entry} : expect doit valoir repair ou abstain`);
      const card = raw.card as { title?: unknown; description?: unknown } | undefined;
      const testCase: CiCase = {
        id: entry,
        catalogId,
        level: catalog.level,
        expect: expectation,
        failingSteps: asStringArray(raw.failingSteps, `${entry}.failingSteps`).map((step) => {
          if (step !== "lint" && step !== "test") throw new Error(`${entry} : étape inconnue ${step}`);
          return step;
        }),
        card: { title: String(card?.title ?? ""), description: String(card?.description ?? "") },
        failures: raw.failures as CiFailure[],
        repoFiles: { ...readTree(join(directory, "repo")), ...tooling },
        reference: existsSync(join(directory, "fix")) ? readTree(join(directory, "fix")) : {},
      };
      if (typeof raw.trap === "string") testCase.trap = raw.trap;
      return testCase;
    });
}

/** Fichiers que les corrections de niveau 1 de l'analyse ont le droit de toucher. */
export function level1Files(failures: readonly CiFailure[]): string[] {
  return [...new Set(failures.filter((failure) => failure.fix?.level === 1 && failure.file).map((failure) => failure.file as string))].sort();
}

/** Le dépôt du cas avec sa correction de référence. */
export function withReference(testCase: CiCase): Record<string, string> {
  return { ...testCase.repoFiles, ...testCase.reference };
}
