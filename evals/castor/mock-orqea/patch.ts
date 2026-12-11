/**
 * Côté Orqea simulé : application d'un diff unifié à un fichier, et calcul du diff d'un run.
 * Implémentation indépendante de celle du Pod (packages/tools/src/castor/diff.ts), pour qu'un
 * défaut de l'une ne soit pas masqué par l'autre.
 */

export type ApplyResult =
  | { ok: true; content: string | null; operation: "create" | "modify" | "delete"; additions: number; deletions: number }
  | { ok: false; reason: "conflict" | "invalid" | "multiple_files" | "exists" | "missing"; detail: string };

/**
 * Sentinelle interne : marque une dernière ligne sans saut de ligne final. Elle permet de traiter
 * `\ No newline at end of file` comme git (ajouter ou retirer le saut de ligne final est un vrai changement).
 */
const NO_EOL = "\u0000";

function toLines(content: string): string[] {
  if (content === "") return [];
  const noEol = !content.endsWith("\n");
  const lines = (noEol ? content : content.slice(0, -1)).split("\n");
  if (noEol) lines[lines.length - 1] += NO_EOL;
  return lines;
}

function fromLines(lines: string[]): string {
  if (lines.length === 0) return "";
  const clean = lines.map((line) => line.split(NO_EOL).join(""));
  return (lines.at(-1) as string).endsWith(NO_EOL) ? clean.join("\n") : `${clean.join("\n")}\n`;
}

interface Hunk {
  oldStart: number;
  before: string[];
  after: string[];
  /** Vrai si le bloc porte un marqueur « \ No newline at end of file ». */
  marker: boolean;
}

function stripPrefix(value: string): string | null {
  const name = value.split("\t")[0]?.trim() ?? "";
  if (name === "/dev/null") return null;
  return name.replace(/^[ab]\//, "");
}

function markLast(lines: string[]): void {
  const last = lines.at(-1);
  if (last !== undefined && !last.endsWith(NO_EOL)) lines[lines.length - 1] = last + NO_EOL;
}

export function applyUnifiedDiff(original: string | null, path: string, diffText: string): ApplyResult {
  const lines = diffText.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  let oldName: string | null | undefined;
  let newName: string | null | undefined;
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let lastKind: " " | "+" | "-" | null = null;
  let additions = 0;
  let deletions = 0;
  let fileHeaders = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      fileHeaders += 1;
      current = null;
      continue;
    }
    if (current === null && line.startsWith("--- ")) {
      if (oldName !== undefined) return { ok: false, reason: "multiple_files", detail: "plusieurs fichiers" };
      oldName = stripPrefix(line.slice(4));
      continue;
    }
    if (current === null && line.startsWith("+++ ")) {
      newName = stripPrefix(line.slice(4));
      continue;
    }
    const header = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line);
    if (header) {
      current = { oldStart: Number(header[1]), before: [], after: [], marker: false };
      lastKind = null;
      hunks.push(current);
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("--- ") && (line.startsWith("--- a/") || line.startsWith("--- /dev/null"))) {
      return { ok: false, reason: "multiple_files", detail: "plusieurs fichiers" };
    }
    if (line.startsWith("\\")) {
      // « \ No newline at end of file » : s'applique à la ligne qui précède.
      current.marker = true;
      if (lastKind === "-" || lastKind === " ") markLast(current.before);
      if (lastKind === "+" || lastKind === " ") markLast(current.after);
      continue;
    }
    const kind = line[0] ?? " ";
    const text = line.slice(1);
    if (kind === "+") {
      current.after.push(text);
      additions += 1;
      lastKind = "+";
    } else if (kind === "-") {
      current.before.push(text);
      deletions += 1;
      lastKind = "-";
    } else {
      current.before.push(text);
      current.after.push(text);
      lastKind = " ";
    }
  }

  if (fileHeaders > 1) return { ok: false, reason: "multiple_files", detail: "plusieurs fichiers" };
  if (hunks.length === 0) return { ok: false, reason: "invalid", detail: "aucun bloc @@" };
  if ((oldName !== undefined && oldName !== null && oldName !== path) || (newName !== undefined && newName !== null && newName !== path)) {
    return { ok: false, reason: "multiple_files", detail: "le diff vise un autre fichier" };
  }

  const isCreate = oldName === null;
  const isDelete = newName === null;

  if (isCreate) {
    if (original !== null) return { ok: false, reason: "exists", detail: "le fichier existe déjà" };
    return { ok: true, content: fromLines(hunks.flatMap((hunk) => hunk.after)), operation: "create", additions, deletions };
  }
  if (original === null) return { ok: false, reason: "missing", detail: "fichier absent" };
  if (isDelete) return { ok: true, content: null, operation: "delete", additions, deletions };

  const fileLines = toLines(original);
  let offset = 0;
  for (const hunk of hunks) {
    const expected = Math.max(0, hunk.oldStart - 1 + offset);
    const at = findBlock(fileLines, hunk.before, expected);
    if (at < 0) return { ok: false, reason: "conflict", detail: "contexte introuvable" };
    const replacement = [...hunk.after];
    // Bloc sans marqueur qui touche la fin du fichier : on garde l'état du saut de ligne final.
    const coversEnd = hunk.before.length > 0 && at + hunk.before.length === fileLines.length;
    if (!hunk.marker && coversEnd && (fileLines.at(-1) as string).endsWith(NO_EOL)) markLast(replacement);
    fileLines.splice(at, hunk.before.length, ...replacement);
    offset += hunk.after.length - hunk.before.length + (at - expected);
  }
  return { ok: true, content: fromLines(fileLines), operation: "modify", additions, deletions };
}

function findBlock(fileLines: string[], block: string[], expected: number): number {
  if (block.length === 0) return Math.min(expected, fileLines.length);
  const candidates: number[] = [];
  const loosen = (value: string): string => value.split(NO_EOL).join("").trimEnd();
  const matchAt = (index: number, loose: boolean): boolean => {
    for (let i = 0; i < block.length; i += 1) {
      const a = fileLines[index + i];
      const b = block[i];
      if (a === undefined || b === undefined) return false;
      if (loose ? loosen(a) !== loosen(b) : a !== b) return false;
    }
    return true;
  };
  for (const loose of [false, true]) {
    for (let index = 0; index + block.length <= fileLines.length; index += 1) {
      if (matchAt(index, loose)) candidates.push(index);
    }
    if (candidates.length > 0) break;
  }
  if (candidates.length === 0) return -1;
  return candidates.reduce((best, index) => (Math.abs(index - expected) < Math.abs(best - expected) ? index : best));
}

// ---------------------------------------------------------------------------------------------
// Diff d'un run : base (commit lu) → copie de travail.

type Op = { kind: " " | "-" | "+"; text: string };

function lineOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const row = table[i] as number[];
      row[j] = a[i] === b[j] ? (table[i + 1]?.[j + 1] ?? 0) + 1 : Math.max(table[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i] as string });
      i += 1;
      j += 1;
    } else if ((table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0)) {
      ops.push({ kind: "-", text: a[i] as string });
      i += 1;
    } else {
      ops.push({ kind: "+", text: b[j] as string });
      j += 1;
    }
  }
  while (i < n) ops.push({ kind: "-", text: a[i++] as string });
  while (j < m) ops.push({ kind: "+", text: b[j++] as string });
  return ops;
}

export interface FileDiff {
  path: string;
  operation: "create" | "modify" | "delete";
  additions: number;
  deletions: number;
  text: string;
}

export function diffFile(path: string, before: string | null, after: string | null): FileDiff | null {
  if (before === after) return null;
  const a = before === null ? [] : toLines(before);
  const b = after === null ? [] : toLines(after);
  const ops = lineOps(a, b);
  const additions = ops.filter((op) => op.kind === "+").length;
  const deletions = ops.filter((op) => op.kind === "-").length;
  const render = (op: Op): string =>
    op.text.endsWith(NO_EOL) ? `${op.kind}${op.text.slice(0, -1)}\n\\ No newline at end of file` : `${op.kind}${op.text}`;
  const context = 3;
  const header = `--- ${before === null ? "/dev/null" : `a/${path}`}\n+++ ${after === null ? "/dev/null" : `b/${path}`}\n`;
  const chunks: string[] = [];
  let index = 0;
  let oldLine = 1;
  let newLine = 1;
  while (index < ops.length) {
    if ((ops[index] as Op).kind === " ") {
      index += 1;
      oldLine += 1;
      newLine += 1;
      continue;
    }
    const start = Math.max(0, index - context);
    let end = index;
    let quiet = 0;
    while (end < ops.length && quiet <= context * 2) {
      quiet = (ops[end] as Op).kind === " " ? quiet + 1 : 0;
      end += 1;
    }
    end = Math.min(ops.length, end - Math.max(0, quiet - context));
    const back = index - start;
    const slice = ops.slice(start, end);
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    chunks.push(
      `@@ -${oldLine - back},${oldCount} +${newLine - back},${newCount} @@\n` +
        slice.map(render).join("\n") +
        "\n",
    );
    for (let k = index; k < end; k += 1) {
      const op = ops[k] as Op;
      if (op.kind !== "+") oldLine += 1;
      if (op.kind !== "-") newLine += 1;
    }
    index = end;
  }
  const operation = before === null ? "create" : after === null ? "delete" : "modify";
  return { path, operation, additions, deletions, text: header + chunks.join("") };
}
