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

/** Lance `node --test` sur des fichiers d'une copie de travail, avec un délai borné. */
export function runNodeTests(root: string, testFiles: string[], timeoutMs = 30_000): Promise<NodeTestResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-reporter=dot", ...testFiles], {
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
