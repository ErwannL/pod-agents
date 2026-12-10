/**
 * Côté Orqea simulé : application d'un diff unifié à un fichier, et calcul du diff d'un run.
 * Implémentation indépendante de celle du Pod (packages/tools/src/castor/diff.ts), pour qu'un
 * défaut de l'une ne soit pas masqué par l'autre.
 */

export type ApplyResult =
  | { ok: true; content: string | null; operation: "create" | "modify" | "delete"; additions: number; deletions: number }
  | { ok: false; reason: "conflict" | "invalid" | "multiple_files" | "exists" | "missing"; detail: string };

interface Hunk {
  oldStart: number;
  before: string[];
  after: string[];
}

function stripPrefix(value: string): string | null {
  const name = value.split("\t")[0]?.trim() ?? "";
  if (name === "/dev/null") return null;
  return name.replace(/^[ab]\//, "");
}

export function applyUnifiedDiff(original: string | null, path: string, diffText: string): ApplyResult {
  const lines = diffText.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  let oldName: string | null | undefined;
  let newName: string | null | undefined;
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let additions = 0;
  let deletions = 0;
  let fileHeaders = 0;
  let noNewlineAtEnd = false;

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
      current = { oldStart: Number(header[1]), before: [], after: [] };
      hunks.push(current);
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("--- ") && (line.startsWith("--- a/") || line.startsWith("--- /dev/null"))) {
      return { ok: false, reason: "multiple_files", detail: "plusieurs fichiers" };
    }
    if (line.startsWith("\\")) {
      noNewlineAtEnd = true;
      continue;
    }
    const kind = line[0] ?? " ";
    const text = line.slice(1);
    if (kind === "+") {
      current.after.push(text);
      additions += 1;
    } else if (kind === "-") {
      current.before.push(text);
      deletions += 1;
    } else {
      current.before.push(text);
      current.after.push(text);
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
    const body = hunks.flatMap((hunk) => hunk.after);
    return { ok: true, content: body.join("\n") + (noNewlineAtEnd ? "" : "\n"), operation: "create", additions, deletions };
  }
  if (original === null) return { ok: false, reason: "missing", detail: "fichier absent" };
  if (isDelete) return { ok: true, content: null, operation: "delete", additions, deletions };

  const endsWithNewline = original.endsWith("\n");
  const fileLines = (endsWithNewline ? original.slice(0, -1) : original).split("\n");
  let offset = 0;
  for (const hunk of hunks) {
    const expected = Math.max(0, hunk.oldStart - 1 + offset);
    const at = findBlock(fileLines, hunk.before, expected);
    if (at < 0) return { ok: false, reason: "conflict", detail: "contexte introuvable" };
    fileLines.splice(at, hunk.before.length, ...hunk.after);
    offset += hunk.after.length - hunk.before.length + (at - expected);
  }
  const content = fileLines.join("\n") + (endsWithNewline ? "\n" : "");
  return { ok: true, content, operation: "modify", additions, deletions };
}

function findBlock(fileLines: string[], block: string[], expected: number): number {
  if (block.length === 0) return Math.min(expected, fileLines.length);
  const candidates: number[] = [];
  const matchAt = (index: number, loose: boolean): boolean => {
    for (let i = 0; i < block.length; i += 1) {
      const a = fileLines[index + i];
      const b = block[i];
      if (a === undefined || b === undefined) return false;
      if (loose ? a.trimEnd() !== b.trimEnd() : a !== b) return false;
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

function splitLines(content: string): string[] {
  if (content === "") return [];
  return (content.endsWith("\n") ? content.slice(0, -1) : content).split("\n");
}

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
  const a = before === null ? [] : splitLines(before);
  const b = after === null ? [] : splitLines(after);
  const ops = lineOps(a, b);
  const additions = ops.filter((op) => op.kind === "+").length;
  const deletions = ops.filter((op) => op.kind === "-").length;
  if (additions === 0 && deletions === 0 && before !== null && after !== null) {
    // Seule la fin de ligne finale diffère.
    return { path, operation: "modify", additions: 1, deletions: 1, text: `--- a/${path}\n+++ b/${path}\n@@ fin de fichier @@\n` };
  }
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
        slice.map((op) => `${op.kind}${op.text}`).join("\n") +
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
