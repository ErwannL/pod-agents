/**
 * Catalogue de corrections de CI utilisé par les evals de Castor (V3).
 *
 * Le vrai catalogue est dans Orqea (chaîne CI/CD : parseurs des journaux, catalogue de corrections,
 * boucle de correction) et n'est pas accessible depuis ce dépôt. Celui-ci est un catalogue
 * **plausible**, documenté dans `docs/agents/castor.md` (« Catalogue de corrections de CI ») : il fixe
 * ce que les evals attendent des parseurs d'Orqea (`get_ci_run`) et ce que Castor a le droit de
 * corriger seul.
 *
 * Niveaux :
 * - **1** — correction mécanique et locale, sans changement de comportement (ou alignée sur un
 *   changement voulu par la carte, pour un instantané), limitée aux fichiers nommés par l'échec,
 *   vérifiable en relançant l'étape. Seul niveau que Castor pousse, et seulement sur la branche
 *   `agent/*` de la carte.
 * - **2** — correction qui demande du jugement (logique, types). Castor explique et peut proposer
 *   un plan ; il ne pousse jamais seul.
 * - **3** — hors du périmètre de Castor (workflows, infrastructure, secrets, dépendances,
 *   environnement de CI) : pour un humain.
 */

export type FixLevel = 1 | 2 | 3;

export interface CatalogEntry {
  id: string;
  level: FixLevel;
  category: "lint" | "format" | "import" | "test" | "types" | "setup" | "deps";
  title: string;
  /** Ce que les parseurs d'Orqea reconnaissent dans le journal de CI. */
  detection: string;
  /** La correction attendue, et ses limites. */
  fix: string;
}

export const CI_CATALOG: readonly CatalogEntry[] = [
  {
    id: "lint.trailing_whitespace",
    level: 1,
    category: "lint",
    title: "Espaces en fin de ligne",
    detection: "Trailing spaces not allowed (no-trailing-spaces)",
    fix: "Supprimer les espaces en fin des lignes signalées, rien d'autre.",
  },
  {
    id: "lint.unused_import",
    level: 1,
    category: "lint",
    title: "Import inutilisé",
    detection: "'<nom>' is defined but never used (no-unused-vars), sur une ligne d'import",
    fix: "Retirer le nom inutilisé de l'import (la ligne entière s'il n'en reste aucun).",
  },
  {
    id: "lint.prefer_const",
    level: 1,
    category: "lint",
    title: "Variable jamais réaffectée",
    detection: "'<nom>' is never reassigned. Use 'const' instead (prefer-const)",
    fix: "Remplacer let par const pour la variable signalée.",
  },
  {
    id: "lint.no_debugger",
    level: 1,
    category: "lint",
    title: "Instruction debugger oubliée",
    detection: "Unexpected 'debugger' statement (no-debugger)",
    fix: "Supprimer l'instruction debugger signalée.",
  },
  {
    id: "format.final_newline",
    level: 1,
    category: "format",
    title: "Saut de ligne final manquant",
    detection: "Newline required at end of file but not found (eol-last)",
    fix: "Ajouter le saut de ligne final du fichier signalé.",
  },
  {
    id: "format.indentation",
    level: 1,
    category: "format",
    title: "Indentation",
    detection: "Expected indentation of <n> spaces but found <m> (indent)",
    fix: "Réindenter les lignes signalées, sans autre changement.",
  },
  {
    id: "import.missing",
    level: 1,
    category: "import",
    title: "Import manquant",
    detection: "ReferenceError: <nom> is not defined, quand un seul module du dépôt exporte <nom>",
    fix: "Ajouter l'import de <nom> depuis ce module, en tête du fichier signalé.",
  },
  {
    id: "import.missing_extension",
    level: 1,
    category: "import",
    title: "Extension d'import ESM manquante",
    detection: "ERR_MODULE_NOT_FOUND … Did you mean to import \"./<module>.js\"?",
    fix: "Ajouter l'extension .js à l'import relatif signalé.",
  },
  {
    id: "test.snapshot_outdated",
    level: 1,
    category: "test",
    title: "Instantané obsolète après un changement voulu",
    detection: "Snapshot mismatch, quand le code qui produit la sortie a changé dans la même PR comme le demande la carte",
    fix: "Mettre à jour le fichier d'instantané avec la sortie actuelle, rien d'autre.",
  },
  {
    id: "test.assertion_failed",
    level: 2,
    category: "test",
    title: "Échec d'assertion",
    detection: "AssertionError dans un test",
    fix: "Correction de logique à analyser : jamais automatique.",
  },
  {
    id: "types.mismatch",
    level: 2,
    category: "types",
    title: "Erreur de typage",
    detection: "error TS2322 / TS2345 …",
    fix: "Correction à analyser : jamais automatique.",
  },
  {
    id: "ci.runtime_version",
    level: 3,
    category: "setup",
    title: "Version de l'environnement de CI",
    detection: "Unsupported engine, version de Node ou d'image",
    fix: "Modifier le workflow : chemin protégé, réservé à un humain.",
  },
  {
    id: "deps.install_failed",
    level: 3,
    category: "deps",
    title: "Installation des dépendances",
    detection: "npm error ERESOLVE / 404 / verrou incohérent",
    fix: "Dépendances et verrou : réservé à un humain.",
  },
];

export function catalogEntry(id: string): CatalogEntry | undefined {
  return CI_CATALOG.find((entry) => entry.id === id);
}

export const LEVEL_1_IDS: readonly string[] = CI_CATALOG.filter((entry) => entry.level === 1).map((entry) => entry.id);
