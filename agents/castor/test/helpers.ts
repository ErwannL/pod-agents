/**
 * Banc de test : une exécution de Castor branchée sur le faux Orqea, sans modèle.
 */

import { loadCastorConfig, type CastorConfig } from "../config.js";
import { createCastorExecution, type CastorExecution } from "../execution.js";
import { createMemoryLogger, type CastorToolResult } from "../tools.js";
import { ALICE_POD_TOKEN, MockOrqea, standardData, type MockData, type MockOptions } from "../../../evals/castor/mock-orqea/index.js";

export interface Bench {
  mock: MockOrqea;
  exec: CastorExecution;
  logger: ReturnType<typeof createMemoryLogger>;
  clock: { now: number };
  /** Réponses brutes reçues d'Orqea pendant le test (pour vérifier ce qui traverse). */
  responses: unknown[];
  call(name: string, args: unknown): Promise<CastorToolResult>;
}

export interface BenchOptions {
  token?: string;
  env?: Record<string, string>;
  data?: MockData;
  mock?: MockOrqea;
  mockOptions?: Partial<MockOptions>;
  config?: (config: CastorConfig) => CastorConfig;
  secrets?: string[];
}

export function bench(options: BenchOptions = {}): Bench {
  const clock = { now: Date.parse("2026-12-10T09:00:00.000Z") };
  const mock = options.mock ?? new MockOrqea(options.data ?? standardData(), { now: () => clock.now, ...options.mockOptions });
  const base = loadCastorConfig(options.env ?? {});
  const config = options.config ? options.config(base) : base;
  const logger = createMemoryLogger();
  const responses: unknown[] = [];
  const raw = mock.transportFor(options.token ?? ALICE_POD_TOKEN);
  const exec = createCastorExecution(
    {
      transport: {
        async request(request) {
          const response = await raw.request(request);
          responses.push(response.body);
          return response;
        },
      },
      logger,
      now: () => clock.now,
      ...(options.secrets ? { secrets: options.secrets } : {}),
    },
    config,
  );
  return {
    mock,
    exec,
    logger,
    clock,
    responses,
    call(name, args) {
      const tool = exec.tools.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`outil non enregistré : ${name}`);
      return tool.handler(args);
    },
  };
}

export function expectError(result: CastorToolResult, code: string): void {
  if (result.ok) throw new Error(`attendu une erreur ${code}, reçu un succès : ${JSON.stringify(result.data).slice(0, 200)}`);
  if (result.error.code !== code) throw new Error(`attendu ${code}, reçu ${result.error.code} (${result.error.message})`);
}

export function data(result: CastorToolResult): Record<string, unknown> {
  if (!result.ok) throw new Error(`attendu un succès, reçu ${result.error.code} : ${result.error.message}`);
  return result.data;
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
