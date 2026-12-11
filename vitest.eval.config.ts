import { defineConfig } from "vitest/config";

// Evals avec modèle (questions de référence, injection, cloisonnement par la conversation, invention).
// Sautées proprement sans clé : voir docs/socle.md et evals/kea/README.md.
export default defineConfig({
  test: {
    name: "evals-model",
    include: ["evals/**/*.eval.ts"],
    environment: "node",
    testTimeout: 180_000,
    hookTimeout: 60_000,
    // Une seule question à la fois : évite les limites de débit de l'API du modèle.
    fileParallelism: false,
  },
});
