/**
 * Relecture de la réponse finale d'Écho en conversation, par le crochet `reviewAnswer` du socle
 * (`defineAgent`, appelé par `runAgent` après le dernier tour quand l'exécution s'est terminée
 * normalement). Branché dans `agent.ts`.
 *
 * Le crochet ne réécrit pas ce qui a déjà été diffusé : la réécriture que demande le cahier n'est
 * pas possible ici. `decideAfterVerification` est donc appelé comme après la réécriture : un texte
 * vérifié est accepté ; sinon l'avertissement est ajouté à la fin de la réponse (filtré par le
 * socle), et les codes des écarts, sans contenu, sont journalisés. Le rapport programmé et les
 * evals passent par `runEcho` (`run.ts`), qui garde la réécriture.
 *
 * Ce que le crochet ne donne pas, et comment Écho s'en passe :
 * - l'origine publique d'Orqea : lue dans les liens que le Pod a calculés pour les résultats
 *   d'outils (champs `url`, politique de liens du socle) ; sans aucun, tout lien est refusé ;
 * - le message de l'utilisateur : les nombres de la demande ne sont pas admis d'office ;
 * - les arguments des appels et le déclencheur : inutiles au vérificateur ; la décision est celle
 *   d'une conversation (le programmé ne passe pas par ici).
 */

import type { AnswerReview, AnswerToReview } from "@pod/core";
import { recordOfReviewed } from "./records.ts";
import { ECHO_MAX_REWRITES, decideAfterVerification } from "./verification.ts";
import { verifyEchoOutput } from "./verifier/index.ts";

/** Origine qui ne correspond à aucun lien : sans lien calculé par le Pod, aucun lien n'est admis. */
const NO_ORIGIN = "https://orqea.invalid";
const MAX_WALK = 20_000;

/** Origine du premier lien `url` d'un résultat d'outil (calculé par la politique de liens du socle). */
export function publicOriginOf(toolResults: AnswerToReview["toolResults"]): string | null {
  let visited = 0;
  const walk = (node: unknown): string | null => {
    if (++visited > MAX_WALK || node === null || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item);
        if (found) return found;
      }
      return null;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "url" && typeof value === "string") {
        try {
          const url = new URL(value);
          if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
        } catch {
          // pas une adresse : on continue
        }
      }
      const found = walk(value);
      if (found) return found;
    }
    return null;
  };
  for (const result of toolResults) {
    if (result.isError) continue;
    try {
      const found = walk(JSON.parse(result.content));
      if (found) return found;
    } catch {
      // contenu illisible : ignoré
    }
  }
  return null;
}

/** Corps du crochet `reviewAnswer` d'Écho. */
export function reviewEchoAnswer(answer: AnswerToReview): AnswerReview {
  const verification = verifyEchoOutput({
    text: answer.text,
    toolCalls: answer.toolResults.map(recordOfReviewed),
    publicOrigin: publicOriginOf(answer.toolResults) ?? NO_ORIGIN,
  });
  const decision = decideAfterVerification({ result: verification, rewritesDone: ECHO_MAX_REWRITES, trigger: "chat" });
  const issues = [...new Set(verification.issues.map((i) => i.code))];
  if (decision.action === "show_with_warning" || decision.action === "withhold") return { issues, append: decision.warning };
  return issues.length > 0 ? { issues } : {};
}
