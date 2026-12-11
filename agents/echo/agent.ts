/**
 * Écho — l'agent de comptes rendus du Pod (cahier : docs/agents/echo.md).
 *
 * V1 : rédaction à la demande (lecture seule). V2 : propositions de publication « Confirmer /
 * Annuler » (`propose_*`), que le front exécute après le clic ; le Pod n'écrit pas. V3 : le rapport
 * programmé, déclenché par Orqea (`schedule`) et exécuté par l'exécuteur différé de la passerelle
 * sous délégation (`src/scheduled.ts`) : collecte, rédaction vérifiée, puis dépôt par deux outils
 * `delegated` que le modèle ne voit jamais (voir docs/agents/echo-implementation.md).
 */

import { defineAgent } from "@pod/core";
import { reviewEchoAnswer } from "./src/review.ts";
import { runEchoDeferred } from "./src/scheduled.ts";
import { ECHO_SCHEDULE_TRIGGER_TOOLS, ECHO_TOOLS } from "./src/tools.ts";

/** Plafond de faits de `collect_activity` : le résultat ne doit pas être coupé à 50 éléments. */
const MAX_FACTS = 300;

export default defineAgent({
  id: "echo",
  name: "Écho",
  description: "Raconte ce qui s'est passé : comptes rendus de période, stand-up, point client, notes de version, résumé de carte.",
  model: "auto", // résolu comme dans Orqea ; recommandé : un modèle de rédaction de milieu de gamme
  recommendedModel: "claude-sonnet-5-5",
  systemPrompt: "./prompt.md",
  tools: [...ECHO_TOOLS],
  maxIterations: 4, // la collecte est faite par un outil, pas par le modèle
  triggers: ["chat", "schedule"],
  // Rapport programmé : la collecte (modèle) et le dépôt (orchestrateur) ; ni lecture libre ni
  // proposition. Le traitement est `runEchoDeferred`, pas la boucle par défaut.
  toolsByTrigger: { schedule: [...ECHO_SCHEDULE_TRIGGER_TOOLS] },
  runDeferred: runEchoDeferred,
  version: "1.2.0",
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
