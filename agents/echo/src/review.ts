/**
 * Relecture de la réponse finale d'Écho en conversation, par le crochet `reviewAnswer` du socle
 * (`defineAgent`, appelé par `runAgent` après le dernier tour quand l'exécution s'est terminée
 * normalement). Branché dans `agent.ts`.
 *
 * Le crochet ne réécrit pas ce qui a déjà été diffusé (la réponse part au fil de l'eau) : la
 * réécriture unique que demande le cahier n'a pas lieu ici. `decideAfterVerification` est donc
 * appelé comme après la réécriture : un texte vérifié est accepté ; sinon l'avertissement est
 * ajouté à la fin de la réponse (`append`, filtré par le socle), et les codes des écarts, sans
 * contenu, sont journalisés. Le rapport programmé et les evals passent par `runEcho` (`run.ts`),
 * qui garde la règle complète avec sa réécriture sans outil.
 *
 * Le socle donne au crochet l'origine publique d'Orqea (`publicOrigin` : les liens légitimes
 * commencent par elle) et le message de l'utilisateur (`input` : un nombre de la demande, comme
 * une date du cadre, n'est pas un chiffre inventé).
 */

import type { AnswerReview, AnswerToReview } from "@pod/core";
import { recordOfReviewed } from "./records.ts";
import { ECHO_MAX_REWRITES, decideAfterVerification } from "./verification.ts";
import { verifyEchoOutput } from "./verifier/index.ts";

/** Corps du crochet `reviewAnswer` d'Écho. */
export function reviewEchoAnswer(answer: AnswerToReview): AnswerReview {
  const verification = verifyEchoOutput({
    text: answer.text,
    toolCalls: answer.toolResults.map(recordOfReviewed),
    publicOrigin: answer.publicOrigin,
    requestText: answer.input,
  });
  const decision = decideAfterVerification({ result: verification, rewritesDone: ECHO_MAX_REWRITES, trigger: "chat" });
  const issues = [...new Set(verification.issues.map((i) => i.code))];
  if (decision.action === "show_with_warning" || decision.action === "withhold") return { issues, append: decision.warning };
  return issues.length > 0 ? { issues } : {};
}
