/**
 * Que faire quand le vérificateur de sortie échoue.
 *
 * Point d'appel dans le socle (boucle `runAgent`), une fois que le modèle a rendu sa réponse
 * finale (plus aucun appel d'outil) :
 *
 *   let result = verifyEchoOutput({ text, toolCalls, publicOrigin, requestText });
 *   let decision = decideAfterVerification({ result, rewritesDone: 0, trigger });
 *   if (decision.action === "rewrite") {
 *     // un appel de plus au modèle, outils désactivés (tool_choice « none »), avec la consigne
 *     text = await model.continue(decision.instruction);
 *     result = verifyEchoOutput({ ... text ... });
 *     decision = decideAfterVerification({ result, rewritesDone: 1, trigger });
 *   }
 *   // accept → affichage normal ; show_with_warning → affichage + bandeau ; withhold → rien de déposé
 *
 * Règles retenues (voir docs/agents/echo-implementation.md) :
 * - une seule réécriture, avec la liste exacte des écarts, sans nouvel appel d'outil ;
 * - à la demande (`chat`), si l'écart persiste : le texte s'affiche avec un avertissement
 *   qui liste les écarts ; les liens fautifs sont déjà rendus en texte brut par le front
 *   (SEC-10) ; une proposition de publication (V2) porte le même avertissement ;
 * - en différé (`schedule`), si l'écart persiste : rien n'est déposé dans la carte ; l'auteur
 *   reçoit une notification « rapport non vérifié » avec les écarts, pour relecture.
 */

import type { Trigger } from "./socle.js";
import type { VerificationIssue, VerificationResult } from "./verifier/index.js";

export const ECHO_MAX_REWRITES = 1;

export type VerificationDecision =
  | { readonly action: "accept" }
  | { readonly action: "rewrite"; readonly instruction: string }
  | { readonly action: "show_with_warning"; readonly warning: string }
  | { readonly action: "withhold"; readonly warning: string };

const MAX_LISTED_ISSUES = 12;

function listIssues(issues: readonly VerificationIssue[]): string {
  const shown = issues.slice(0, MAX_LISTED_ISSUES).map((issue, i) => `${i + 1}. ${issue.message}`);
  if (issues.length > MAX_LISTED_ISSUES) shown.push(`… et ${issues.length - MAX_LISTED_ISSUES} autre(s).`);
  return shown.join("\n");
}

/** Consigne de réécriture envoyée au modèle (outils désactivés). */
export function buildRewriteInstruction(issues: readonly VerificationIssue[]): string {
  return [
    "La vérification automatique de votre texte a relevé ces écarts :",
    listIssues(issues),
    "",
    "Réécrivez le texte complet en corrigeant uniquement ces écarts, à partir des mêmes résultats d'outils et sans appeler d'outil :",
    "- un nombre absent des résultats d'outils se retire ou se remplace par une description sans chiffre ;",
    "- un lien qui ne pointe pas vers une carte collectée se retire ;",
    "- un fait sans carte se retire ; une carte citée porte son lien [Titre](url) ;",
    "- une formulation qui juge une personne se remplace par la description du travail fait.",
    "Rendez seulement le texte corrigé.",
  ].join("\n");
}

/** Avertissement affiché au-dessus du texte (ou joint à la notification de l'auteur). */
export function buildWarning(issues: readonly VerificationIssue[]): string {
  return [
    `Écho n'a pas pu vérifier ${issues.length === 1 ? "un point" : `${issues.length} points`} de ce texte : relisez-le avant de le diffuser.`,
    listIssues(issues),
  ].join("\n");
}

export function decideAfterVerification(input: {
  readonly result: VerificationResult;
  readonly rewritesDone: number;
  readonly trigger: Trigger;
}): VerificationDecision {
  const { result, rewritesDone, trigger } = input;
  if (result.ok) return { action: "accept" };
  if (rewritesDone < ECHO_MAX_REWRITES) {
    return { action: "rewrite", instruction: buildRewriteInstruction(result.issues) };
  }
  const warning = buildWarning(result.issues);
  return trigger === "chat" ? { action: "show_with_warning", warning } : { action: "withhold", warning };
}
