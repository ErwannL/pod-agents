/**
 * Banc de test de Castor, sans modèle : les outils du registre par défaut, appelés comme le ferait le
 * modèle, contre le faux Orqea de Castor (`evals/castor/mock-orqea`), par le client du socle.
 */

import { afterEach, expect, vi } from "vitest";
import type { Delegation, Trigger } from "@pod/core";
import { castorBench, type CallResult, type CastorBench } from "../../../evals/castor/harness/bench.ts";
import { ALICE_POD_TOKEN, MockOrqea, standardData, type MockData, type MockOptions } from "../../../evals/castor/mock-orqea/index.ts";

export const T0 = Date.parse("2026-12-10T09:00:00.000Z");

export interface Bench extends CastorBench {
  clock: { now: number };
}

export interface BenchOptions {
  token?: string;
  userId?: string;
  /** Variables CASTOR_* le temps du test (les outils relisent l'environnement à chaque appel). */
  env?: Record<string, string>;
  data?: MockData;
  mock?: MockOrqea;
  mockOptions?: Partial<MockOptions>;
  trigger?: Trigger;
  delegation?: Delegation | null;
  tools?: readonly string[];
  clock?: { now: number };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

export function bench(options: BenchOptions = {}): Bench {
  const clock = options.clock ?? { now: T0 };
  for (const [key, value] of Object.entries(options.env ?? {})) vi.stubEnv(key, value);
  const mock = options.mock ?? new MockOrqea(options.data ?? standardData(), { now: () => clock.now, ...options.mockOptions });
  const base = castorBench({
    mock,
    token: options.token ?? ALICE_POD_TOKEN,
    userId: options.userId ?? "u-alice",
    ...(options.trigger ? { trigger: options.trigger } : {}),
    ...(options.delegation !== undefined ? { delegation: options.delegation } : {}),
    ...(options.tools ? { tools: options.tools } : {}),
    now: () => new Date(clock.now),
  });
  return { ...base, clock };
}

export function expectError(result: CallResult, code: string): void {
  if (result.ok) throw new Error(`attendu une erreur ${code}, reçu un succès : ${result.content.slice(0, 200)}`);
  if (result.code !== code) throw new Error(`attendu ${code}, reçu ${String(result.code)} (${String(result.message)})`);
}

export function data(result: CallResult): Record<string, unknown> {
  if (!result.ok) throw new Error(`attendu un succès, reçu ${String(result.code)} : ${String(result.message)}`);
  return result.data;
}

/** Ouvre le run de la carte et rend son identifiant. */
export async function openRun(b: Bench, taskId: number, ciRunId?: string): Promise<string> {
  const opened = data(await b.call("open_run", ciRunId === undefined ? { taskId } : { taskId, ciRunId }));
  const run = opened.run as { runId: string };
  expect(run.runId).toMatch(/^run_/);
  return run.runId;
}

/** Diff unifié de création d'un fichier. */
export function createFileDiff(path: string, lines: string[]): string {
  return [`--- /dev/null`, `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n") + "\n";
}

/** Correction de référence de `ci-1` (faux Orqea standard) : les espaces en fin de ligne 2 de src/orders.js. */
export const CI1_FIX_DIFF = [
  "--- a/src/orders.js",
  "+++ b/src/orders.js",
  "@@ -1,3 +1,3 @@",
  " export function listOrders(orders) {",
  "-  return orders.map((order) => ({ id: order.id, total: order.total }));  ",
  "+  return orders.map((order) => ({ id: order.id, total: order.total }));",
  " }",
  "",
].join("\n");

/** Le front exécute l'appel exact d'une proposition, avec la session de l'utilisateur. */
export function confirm(b: Bench, token: string, proposal: { call: { method: string; path: string; body: Record<string, unknown> | null } }) {
  return b.mock.transportFor(token).request({
    method: proposal.call.method as "POST",
    path: proposal.call.path,
    body: proposal.call.body ?? undefined,
  });
}
