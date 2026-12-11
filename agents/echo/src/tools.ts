/**
 * Outils d'Écho, par version. Tous vivent dans le registre du socle (`@pod/tools`) : Écho ne les
 * déclare que par leur nom.
 *
 * - `collect_activity` : `packages/tools/src/collect_activity.ts`, dans `createDefaultRegistry`.
 * - `get_task`, `list_boards`, `list_lists`, `list_labels` : outils partagés de lecture du socle.
 * - V2 `propose_*` : `packages/tools/src/propose_publication.ts`. Pas encore dans
 *   `createDefaultRegistry` : le handler d'un outil `propose_*` doit connaître l'agent du contexte
 *   (le registre compare `proposal.agentId` à `ctx.agentId`) et `ToolContext` ne le donne pas.
 *   `echoV2Registry()` les ajoute, construits pour Écho, en attendant.
 */

import { ToolRegistry, createDefaultRegistry, publicationProposalTools } from "@pod/tools";

/** V1 — Rédaction : lecture seule, aucun outil d'écriture. */
export const ECHO_V1_TOOLS = ["collect_activity", "get_task", "list_boards", "list_lists", "list_labels"] as const;
export type EchoV1ToolName = (typeof ECHO_V1_TOOLS)[number];

/** V2 — Diffusion confirmée : propositions « Confirmer / Annuler », jamais exécutées par le Pod. */
export const ECHO_PROPOSAL_TOOLS = ["propose_comment", "propose_report_card", "propose_email_members"] as const;
export type EchoProposalToolName = (typeof ECHO_PROPOSAL_TOOLS)[number];

export const ECHO_V2_TOOLS = [...ECHO_V1_TOOLS, ...ECHO_PROPOSAL_TOOLS] as const;
export type EchoToolName = (typeof ECHO_V2_TOOLS)[number];

/** Outils partagés de lecture du socle qu'Écho utilise. */
export const SHARED_TOOLS_FROM_SOCLE = ["get_task", "list_boards", "list_lists", "list_labels"] as const;

/**
 * Registre du socle, plus les outils V2 d'Écho construits pour l'agent `echo` (voir l'en-tête).
 * À supprimer dès que `createDefaultRegistry` les enregistre lui-même.
 */
export function echoV2Registry(agentId = "echo"): ToolRegistry {
  const [comment, reportCard, emailMembers] = publicationProposalTools(agentId);
  return createDefaultRegistry().register(comment).register(reportCard).register(emailMembers);
}

/** Registre seul des outils V2 (tests de cloisonnement, sur un agent donné). */
export function proposalRegistry(agentId: string): ToolRegistry {
  const [comment, reportCard, emailMembers] = publicationProposalTools(agentId);
  return new ToolRegistry().register(comment).register(reportCard).register(emailMembers);
}
