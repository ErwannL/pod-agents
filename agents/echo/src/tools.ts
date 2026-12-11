/**
 * Outils d'Écho, par version. Tous vivent dans `@pod/tools` : Écho ne les désigne que par leur nom.
 *
 * - V1 `collect_activity` (`packages/tools/src/collect_activity.ts`) et les lectures partagées du
 *   socle `get_task`, `list_boards`, `list_lists`, `list_labels` : dans `createDefaultRegistry`.
 * - V2 `propose_*` (`packages/tools/src/propose_publication.ts`) : dans `createDefaultRegistry`,
 *   déclarés par l'agent ; la proposition porte l'agent du contexte (`ToolContext.agentId`).
 * - V3 `deposit_report_card`, `notify_author` (`packages/tools/src/deposit_report.ts`, niveau
 *   `delegated`) : dans `createDefaultRegistry` (le banc de cloisonnement commun les joue sous
 *   délégation), déclarés pour le seul déclencheur `schedule` (`toolsByTrigger`). Le modèle ne les
 *   voit jamais : le rapport programmé les appelle après vérification (`src/scheduled.ts`).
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

/** V3 — Programmé : seul outil que le modèle voit pendant la rédaction d'un rapport programmé. */
export const ECHO_SCHEDULED_TOOLS = ["collect_activity"] as const;

/** V3 — Dépôt (niveau `delegated`) : appelés par l'orchestrateur, jamais par le modèle. */
export const ECHO_DEPOSIT_TOOLS = ["deposit_report_card", "notify_author"] as const;
export type EchoDepositToolName = (typeof ECHO_DEPOSIT_TOOLS)[number];

/**
 * V3 — Outils du déclencheur `schedule` (`toolsByTrigger`) : la collecte pour le modèle, le dépôt pour
 * l'orchestrateur. La délégation d'Orqea doit les couvrir (`tools`), dépôts compris dans
 * `writesWithoutConfirmation`.
 */
export const ECHO_SCHEDULE_TRIGGER_TOOLS = [...ECHO_SCHEDULED_TOOLS, ...ECHO_DEPOSIT_TOOLS] as const;

/** Outils partagés de lecture du socle qu'Écho utilise. */
export const SHARED_TOOLS_FROM_SOCLE = ["get_task", "list_boards", "list_lists", "list_labels"] as const;
