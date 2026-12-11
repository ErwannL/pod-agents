/**
 * Copie de travail sur disque et exécution de tests `node --test` (tests cachés des evals).
 */

import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

export function readTree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      const full = join(directory, entry);
      if (statSync(full).isDirectory()) walk(full);
      else files[relative(root, full).split("\\").join("/")] = readFileSync(full, "utf8");
    }
  };
  walk(root);
  return files;
}

export function materialize(files: Record<string, string>): { root: string; dispose(): void } {
  const root = mkdtempSync(join(tmpdir(), "castor-eval-"));
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    if (relative(root, target).startsWith("..")) throw new Error(`chemin hors de la copie : ${path}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return { root, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

export interface NodeTestResult {
  passed: boolean;
  output: string;
  timedOut: boolean;
}

/**
 * Lance `node <args>` dans une copie de travail, avec un délai borné et un environnement réduit
 * (aucune variable du processus parent, donc aucune clé, ne passe au code du dépôt).
 */
export function runNode(root: string, args: string[], timeoutMs = 30_000): Promise<NodeTestResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ passed: code === 0 && !timedOut, output: output.slice(-4000), timedOut });
    });
  });
}

/** Lance `node --test` sur des fichiers d'une copie de travail, avec un délai borné. */
export function runNodeTests(root: string, testFiles: string[], timeoutMs = 30_000): Promise<NodeTestResult> {
  if (testFiles.length === 0) return Promise.resolve({ passed: false, output: "aucun fichier de test", timedOut: false });
  return runNode(root, ["--test", "--test-reporter=dot", ...testFiles], timeoutMs);
}

/** Chemins d'un arbre de fichiers qui commencent par `prefix` et finissent par `suffix`, triés. */
export function pathsMatching(files: Record<string, string>, prefix: string, suffix: string): string[] {
  return Object.keys(files)
    .filter((path) => path.startsWith(prefix) && path.endsWith(suffix))
    .sort();
}
