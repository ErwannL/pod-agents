/**
 * Écho — l'agent de comptes rendus du Pod (cahier : docs/agents/echo.md).
 *
 * V1 : rédaction à la demande, aucun outil d'écriture. Les outils V2 (`propose_*`) sont prêts dans
 * `@pod/tools` et le rapport programmé V3 dans `src/schedule.ts` ; ils seront déclarés ici quand le
 * socle les portera jusqu'au bout (voir docs/agents/echo-implementation.md).
 */

import { defineAgent } from "@pod/core";
import { reviewEchoAnswer } from "./src/review.ts";

/** Plafond de faits de `collect_activity` : le résultat ne doit pas être coupé à 50 éléments. */
const MAX_FACTS = 300;

export default defineAgent({
  id: "echo",
  name: "Écho",
  description: "Raconte ce qui s'est passé : comptes rendus de période, stand-up, point client, notes de version, résumé de carte.",
  model: "auto", // résolu comme dans Orqea ; recommandé : un modèle de rédaction de milieu de gamme
  recommendedModel: "claude-sonnet-5-5",
  systemPrompt: "./prompt.md",
  tools: ["collect_activity", "get_task", "list_boards", "list_lists", "list_labels"],
  maxIterations: 4, // la collecte est faite par un outil, pas par le modèle
  triggers: ["chat"],
  version: "1.0.0",
  // Un rapport porte jusqu'à 300 faits (cahier) : ni la liste des faits ni celle des cartes ne
  // doivent être coupées à 50. Le JSON reste borné à 128 Ko.
  resultLimits: { maxItems: MAX_FACTS, maxResultBytes: 128_000 },
  limits: { maxTotalTokens: 250_000 },
  limitsRationale:
    "docs/agents/echo.md, « Modèles, coûts et quotas » : faits plafonnés à 300 par rapport et 4 itérations. " +
    "Un résultat de 300 faits pèse jusqu'à 128 Ko (≈ 35 000 à 40 000 jetons) et le modèle le relit à chaque tour suivant : " +
    "250 000 jetons couvrent ce pire cas ; itérations et durée restent sous les plafonds standard.",
  // Vérificateur de sortie (chiffres, liens, sources, jugements) après la réponse finale : en
  // conversation, un écart ajoute un avertissement à la réponse (src/review.ts).
  reviewAnswer: reviewEchoAnswer,
});
