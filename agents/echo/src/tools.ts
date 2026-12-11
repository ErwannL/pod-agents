/**
 * Outils d'Écho, par version. Tous vivent dans `@pod/tools` : Écho ne les désigne que par leur nom.
 *
 * - V1 `collect_activity` (`packages/tools/src/collect_activity.ts`) et les lectures partagées du
 *   socle `get_task`, `list_boards`, `list_lists`, `list_labels` : dans `createDefaultRegistry`.
 * - V2 `propose_*` (`packages/tools/src/propose_publication.ts`) : dans `createDefaultRegistry`,
 *   déclarés par l'agent ; la proposition porte l'agent du contexte (`ToolContext.agentId`).
 */

/** V1 — Rédaction : lecture seule. */
export const ECHO_V1_TOOLS = ["collect_activity", "get_task", "list_boards", "list_lists", "list_labels"] as const;
export type EchoV1ToolName = (typeof ECHO_V1_TOOLS)[number];

/** V2 — Diffusion confirmée : propositions « Confirmer / Annuler », jamais exécutées par le Pod. */
export const ECHO_PROPOSAL_TOOLS = ["propose_comment", "propose_report_card", "propose_email_members"] as const;
export type EchoProposalToolName = (typeof ECHO_PROPOSAL_TOOLS)[number];

/** Outils que l'agent déclare (`agent.ts`) : ceux que le modèle voit en conversation. */
export const ECHO_TOOLS = [...ECHO_V1_TOOLS, ...ECHO_PROPOSAL_TOOLS] as const;
export type EchoToolName = (typeof ECHO_TOOLS)[number];

/** Outils partagés de lecture du socle qu'Écho utilise. */
export const SHARED_TOOLS_FROM_SOCLE = ["get_task", "list_boards", "list_lists", "list_labels"] as const;
