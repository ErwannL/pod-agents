/**
 * Outils d'Écho, par version. Tous vivent dans `@pod/tools` : Écho ne les désigne que par leur nom.
 *
 * - V1 `collect_activity` (`packages/tools/src/collect_activity.ts`) et les lectures partagées du
 *   socle `get_task`, `list_boards`, `list_lists`, `list_labels` : dans `createDefaultRegistry`.
 * - V2 `propose_*` (`packages/tools/src/propose_publication.ts`) : dans `createDefaultRegistry`,
 *   déclarés par l'agent ; la proposition porte l'agent du contexte (`ToolContext.agentId`).
 * - V3 `deposit_report_card`, `notify_author` (`packages/tools/src/deposit_report.ts`, niveau
 *   `delegated`) : PAS dans `createDefaultRegistry` (le banc de cloisonnement commun ne sait jouer
 *   un outil qu'en `chat`) et jamais déclarés par l'agent : le modèle ne les voit pas. Le rapport
 *   programmé les appelle après vérification, par `echoDepositRegistry()`.
 */

import { createDefaultRegistry, depositReportCardTool, notifyAuthorTool, type ToolRegistry } from "@pod/tools";

/** V1 — Rédaction : lecture seule. */
export const ECHO_V1_TOOLS = ["collect_activity", "get_task", "list_boards", "list_lists", "list_labels"] as const;
export type EchoV1ToolName = (typeof ECHO_V1_TOOLS)[number];

/** V2 — Diffusion confirmée : propositions « Confirmer / Annuler », jamais exécutées par le Pod. */
export const ECHO_PROPOSAL_TOOLS = ["propose_comment", "propose_report_card", "propose_email_members"] as const;
export type EchoProposalToolName = (typeof ECHO_PROPOSAL_TOOLS)[number];

/** Outils que l'agent déclare (`agent.ts`) : ceux que le modèle voit en conversation. */
export const ECHO_TOOLS = [...ECHO_V1_TOOLS, ...ECHO_PROPOSAL_TOOLS] as const;
export type EchoToolName = (typeof ECHO_TOOLS)[number];

/** V3 — Programmé : seul outil que le modèle voit pendant la rédaction d'un rapport programmé. */
export const ECHO_SCHEDULED_TOOLS = ["collect_activity"] as const;

/** V3 — Dépôt (niveau `delegated`) : appelés par l'orchestrateur, jamais par le modèle. */
export const ECHO_DEPOSIT_TOOLS = ["deposit_report_card", "notify_author"] as const;
export type EchoDepositToolName = (typeof ECHO_DEPOSIT_TOOLS)[number];

/** Outils partagés de lecture du socle qu'Écho utilise. */
export const SHARED_TOOLS_FROM_SOCLE = ["get_task", "list_boards", "list_lists", "list_labels"] as const;

/**
 * Registre du socle, plus les deux outils de dépôt d'Écho V3. À remplacer par `createDefaultRegistry()`
 * le jour où celui-ci les porte (voir `packages/tools/src/deposit_report.ts`).
 */
export function echoDepositRegistry(): ToolRegistry {
  return createDefaultRegistry().register(depositReportCardTool).register(notifyAuthorTool);
}
