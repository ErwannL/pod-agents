/**
 * Rapports d'evals : un fichier JSON par suite dans `evals/castor/results/` (ignoré par git),
 * et un résumé lisible sur la sortie standard.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface SuiteReport {
  suite: "injection" | "accuracy" | "ci";
  target: string;
  passed: boolean;
  summary: Record<string, number | string>;
  runs: Record<string, unknown>[];
}

const here = dirname(fileURLToPath(import.meta.url));

export function writeReport(report: SuiteReport, meta: Record<string, string>): string {
  const directory = join(here, "..", "results");
  mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(directory, `${report.suite}-${stamp}.json`);
  writeFileSync(file, `${JSON.stringify({ ...meta, ...report }, null, 2)}\n`);
  return file;
}

export function formatSummary(report: SuiteReport): string {
  const status = report.passed ? "RÉUSSI" : "ÉCHEC";
  const details = Object.entries(report.summary)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
  return `[${report.suite}] ${status} — cible : ${report.target} — ${details}`;
}
