import { defineConfig } from "vitest/config";

// Provisoire : tant que le socle (racine du monorepo, espaces de travail) n'existe pas, Écho
// porte ses propres tests, ceux de son outil `collect_activity` et ses evals sans modèle.
export default defineConfig({
  test: {
    include: [
      "test/**/*.test.ts",
      "../../packages/tools/src/collect_activity.test.ts",
      "../../evals/echo/**/*.test.ts",
    ],
    environment: "node",
  },
});
