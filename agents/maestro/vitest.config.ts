import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests sans modèle de Maestro (unitaires, cloisonnement, pas d'écriture, annulation).
 * Couvre aussi packages/tools/src/maestro et le banc de evals/maestro, qui n'ont pas
 * encore de configuration propre tant que le socle n'est pas branché.
 * Les jeux qui appellent le modèle (*.eval.test.ts) sont exclus : voir vitest.eval.config.ts.
 */
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export const sharedResolve = {
  alias: {
    zod: here("./node_modules/zod"),
    "@anthropic-ai/sdk": here("./node_modules/@anthropic-ai/sdk"),
  },
};

export default defineConfig({
  resolve: sharedResolve,
  test: {
    root: here("../.."),
    include: [
      "agents/maestro/test/**/*.test.ts",
      "packages/tools/src/maestro/**/*.test.ts",
      "evals/maestro/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/*.eval.test.ts"],
    environment: "node",
  },
});
