import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Le paquet @pod/tamis est autonome en attendant le workspace du socle :
// la racine de test est celle du monorepo, pour inclure aussi
// packages/tools/src/tamis/ et evals/tamis/.
const racine = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  root: racine,
  test: {
    globals: true,
    environment: "node",
    include: [
      "agents/tamis/test/**/*.test.ts",
      "packages/tools/src/tamis/**/*.test.ts",
      "evals/tamis/**/*.test.ts",
    ],
    testTimeout: 20_000,
  },
});
