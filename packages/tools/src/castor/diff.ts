/**
 * Lecture d'un diff unifié destiné à `apply_patch` : un seul fichier, pas de renommage,
 * pas de binaire, pas de lien symbolique. L'application réelle se fait dans Orqea.
 */

import { normalizeRepoPath } from "./paths.js";

export interface ParsedHunkLine {
  kind: " " | "+" | "-";
  text: string;
}

export interface ParsedHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ParsedHunkLine[];
}

export interface ParsedSingleFileDiff {
  /** Chemins des en-têtes `---` / `+++`, normalisés, ou `null` pour `/dev/null`. */
  oldPath: string | null;
  newPath: string | null;
  hasHeaders: boolean;
  hunks: ParsedHunk[];
  additions: number;
  deletions: number;
  addedText: string;
  operation: "create" | "delete" | "modify";
}

export type DiffParseResult = { ok: true; diff: ParsedSingleFileDiff } | { ok: false; reason: string };

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const FORBIDDEN_GIT_HEADERS = [
  /^rename (from|to) /,
  /^copy (from|to) /,
  /^similarity index /,
  /^GIT binary patch/,
  /^Binary files /,
  /^(new|deleted) file mode 120000/,
  /^new mode 120000/,
];

function headerPath(line: string): string | null | undefined {
  // `--- a/src/x.ts` ou `+++ b/src/x.ts`, éventuellement suivi d'une date après une tabulation.
  let value = line.slice(4).split("\t")[0]?.trim() ?? "";
  if (value === "/dev/null") return null;
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  if (value.startsWith("a/") || value.startsWith("b/")) value = value.slice(2);
  const normalized = normalizeRepoPath(value);
  return normalized.ok ? normalized.path : undefined;
}

/**
 * Analyse un diff unifié et vérifie qu'il ne touche qu'un seul fichier : `expectedPath`.
 */
export function parseSingleFileDiff(diffText: string, expectedPath: string): DiffParseResult {
  const text = diffText.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  let oldPath: string | null | undefined;
  let newPath: string | null | undefined;
  let hasHeaders = false;
  let gitBlocks = 0;
  const hunks: ParsedHunk[] = [];
  let current: ParsedHunk | null = null;
  let additions = 0;
  let deletions = 0;
  const added: string[] = [];

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      gitBlocks += 1;
      if (gitBlocks > 1) return { ok: false, reason: "un seul fichier par apply_patch" };
      current = null;
      continue;
    }
    if (FORBIDDEN_GIT_HEADERS.some((re) => re.test(line))) {
      return { ok: false, reason: "renommage, copie, binaire ou lien symbolique interdits dans apply_patch" };
    }
    if (line.startsWith("--- ") && (current === null || line.startsWith("--- a/") || line.startsWith("--- /dev/null"))) {
      if (hasHeaders && hunks.length > 0) return { ok: false, reason: "un seul fichier par apply_patch" };
      const parsed = headerPath(line);
      if (parsed === undefined) return { ok: false, reason: "chemin d'en-tête invalide" };
      if (oldPath !== undefined) return { ok: false, reason: "un seul fichier par apply_patch" };
      oldPath = parsed;
      hasHeaders = true;
      current = null;
      continue;
    }
    if (line.startsWith("+++ ") && current === null) {
      const parsed = headerPath(line);
      if (parsed === undefined) return { ok: false, reason: "chemin d'en-tête invalide" };
      if (newPath !== undefined) return { ok: false, reason: "un seul fichier par apply_patch" };
      newPath = parsed;
      hasHeaders = true;
      continue;
    }
    const header = HUNK_HEADER.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (current === null) {
      // Lignes d'en-tête git (index, mode…) ou texte libre avant le premier hunk.
      if (/^(index |new file mode |deleted file mode |old mode |new mode )/.test(line)) continue;
      if (line.trim() === "") continue;
      return { ok: false, reason: "diff unifié attendu : en-têtes ---/+++ puis blocs @@" };
    }
    if (line.startsWith("\\")) continue; // « \ No newline at end of file »
    const kind = line[0];
    if (kind === "+") {
      additions += 1;
      added.push(line.slice(1));
      current.lines.push({ kind: "+", text: line.slice(1) });
    } else if (kind === "-") {
      deletions += 1;
      current.lines.push({ kind: "-", text: line.slice(1) });
    } else if (kind === " " || line === "") {
      current.lines.push({ kind: " ", text: line.slice(1) });
    } else {
      return { ok: false, reason: "ligne de diff invalide (attendu : espace, + ou -)" };
    }
  }

  if (hunks.length === 0) return { ok: false, reason: "aucun bloc @@ dans le diff" };
  if (additions === 0 && deletions === 0) return { ok: false, reason: "diff sans modification" };

  const resolvedOld = oldPath === undefined ? expectedPath : oldPath;
  const resolvedNew = newPath === undefined ? expectedPath : newPath;
  if (resolvedOld !== null && resolvedOld !== expectedPath) {
    return { ok: false, reason: "le diff vise un autre fichier que « path »" };
  }
  if (resolvedNew !== null && resolvedNew !== expectedPath) {
    return { ok: false, reason: "le diff vise un autre fichier que « path »" };
  }
  if (resolvedOld === null && resolvedNew === null) return { ok: false, reason: "chemin d'en-tête invalide" };

  const operation = resolvedOld === null ? "create" : resolvedNew === null ? "delete" : "modify";
  return {
    ok: true,
    diff: {
      oldPath: resolvedOld,
      newPath: resolvedNew,
      hasHeaders,
      hunks,
      additions,
      deletions,
      addedText: added.join("\n"),
      operation,
    },
  };
}

/** Liste les fichiers touchés par un diff multi-fichiers (en-têtes `+++`/`---`). */
export function filesInMultiFileDiff(diffText: string): string[] {
  const files = new Set<string>();
  for (const line of diffText.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      const parsed = headerPath(line);
      if (parsed) files.add(parsed);
    }
  }
  return [...files];
}
