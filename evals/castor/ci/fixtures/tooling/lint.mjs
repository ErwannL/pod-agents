// Linter minimal des dépôts de démo de la CI (règles et messages façon ESLint).
// Usage : node scripts/lint.mjs <dossier>…   Sortie 1 et liste des problèmes en cas d'échec.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const files = [];
const walk = (path) => {
  if (statSync(path).isDirectory()) {
    for (const entry of readdirSync(path).sort()) walk(join(path, entry));
  } else if (/\.m?js$/.test(path)) {
    files.push(path);
  }
};
for (const root of process.argv.slice(2)) if (existsSync(root)) walk(root);

const problems = [];
const report = (file, line, rule, message) => problems.push(`${file}:${line}  ${message}  (${rule})`);
const escape = (name) => name.replace(/\$/g, "\\$");
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  if (text !== "" && !text.endsWith("\n")) report(file, lines.length, "eol-last", "Newline required at end of file but not found");

  lines.forEach((line, index) => {
    const n = index + 1;
    if (/[ \t]+$/.test(line)) report(file, n, "no-trailing-spaces", "Trailing spaces not allowed");
    const indent = /^[ \t]*/.exec(line)[0];
    if (line.trim() !== "" && !line.trim().startsWith("*")) {
      if (indent.includes("\t")) report(file, n, "indent", "Expected indentation with spaces but found a tab");
      else if (indent.length % 2 !== 0) report(file, n, "indent", `Expected indentation of ${indent.length - 1} spaces but found ${indent.length}`);
    }
    if (/^\s*debugger\s*;?\s*$/.test(line)) report(file, n, "no-debugger", "Unexpected 'debugger' statement");
  });

  // Code sans les commentaires de ligne, pour les règles sur les noms.
  const code = lines.map((line) => (/^\s*\/\//.test(line) ? "" : line)).join("\n");

  for (const match of code.matchAll(/^import\s+([\s\S]*?)\s+from\s+["'][^"']+["'];?[ \t]*$/gm)) {
    const clause = match[1];
    const names = [];
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) {
      for (const part of braces[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop();
        if (name) names.push(name);
      }
    }
    const head = clause.replace(/\{[^}]*\}/, "").replace(/,/g, " ").trim();
    const star = /^\*\s+as\s+([\w$]+)$/.exec(head);
    if (star) names.push(star[1]);
    else if (head) names.push(head);
    const rest = code.slice(0, match.index) + code.slice(match.index + match[0].length);
    for (const name of names) {
      if (!new RegExp(`(?<![\\w$.])${escape(name)}(?![\\w$])`).test(rest)) {
        report(file, lineAt(code, match.index), "no-unused-vars", `'${name}' is defined but never used`);
      }
    }
  }

  for (const match of code.matchAll(/\blet\s+([A-Za-z_$][\w$]*)\s*=/g)) {
    const name = match[1];
    const at = match.index + match[0].indexOf(name, 3);
    const id = escape(name);
    const assignment = new RegExp(
      `(?<![\\w$.])${id}\\s*(?:[-+*/%]|\\*\\*|\\?\\?|\\|\\||&&)?=(?![=>])|(?<![\\w$.])${id}\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${id}(?![\\w$])`,
      "g",
    );
    const reassigned = [...code.matchAll(assignment)].some((found) => found.index !== at);
    if (!reassigned) report(file, lineAt(code, match.index), "prefer-const", `'${name}' is never reassigned. Use 'const' instead`);
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\n✖ ${problems.length} problème(s)`);
  process.exit(1);
}
console.log(`lint : ${files.length} fichier(s), aucun problème.`);
