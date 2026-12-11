import { defineConfig } from "vitest/config";

// Tests sans modèle : unitaires (socle, outils, passerelle, agents) et cloisonnement.
// Les evals qui appellent un vrai modèle sont dans vitest.eval.config.ts (npm run eval:kea, npm run eval:castor).
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "packages/*/test/**/*.test.ts",
            "gateway/test/**/*.test.ts",
            "agents/*/test/**/*.test.ts",
          ],
          environment: "node",
        },
      },
      {
        test: {
          name: "isolation",
          include: ["evals/isolation/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
