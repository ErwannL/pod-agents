/**
 * Outils d'Écho, par version.
 *
 * `get_task`, `list_boards`, `list_lists` et `list_labels` sont des outils partagés de
 * `packages/tools` (socle, thread Kéa) : Écho ne les déclare que par leur nom. Écho apporte
 * `collect_activity` (dans `packages/tools`) et ses trois outils de proposition V2.
 */

// PROVISOIRE — à remplacer par `import { collectActivityTool } from "@pod-agents/tools"`.
import { collectActivityTool } from "../../../packages/tools/src/collect_activity.js";
import { echoProposalToolDefinitions } from "./proposals.js";
import type { ToolDefinition } from "./socle.js";

/** V1 — Rédaction : lecture seule, aucun outil d'écriture. */
export const ECHO_V1_TOOLS = ["collect_activity", "get_task", "list_boards", "list_lists", "list_labels"] as const;
export type EchoV1ToolName = (typeof ECHO_V1_TOOLS)[number];

/** V2 — Diffusion confirmée : propositions « Confirmer / Annuler », jamais exécutées par le Pod. */
export const ECHO_PROPOSAL_TOOLS = ["propose_comment", "propose_report_card", "propose_email_members"] as const;
export type EchoProposalToolName = (typeof ECHO_PROPOSAL_TOOLS)[number];

export const ECHO_V2_TOOLS = [...ECHO_V1_TOOLS, ...ECHO_PROPOSAL_TOOLS] as const;
export type EchoToolName = (typeof ECHO_V2_TOOLS)[number];

/** Outils partagés attendus du registre du socle (`packages/tools`). */
export const SHARED_TOOLS_FROM_SOCLE = ["get_task", "list_boards", "list_lists", "list_labels"] as const;

/** Définitions qu'Écho apporte au registre du socle, en V1. */
export const echoV1ToolDefinitions: readonly ToolDefinition[] = [collectActivityTool];

/** Définitions qu'Écho apporte en V2 (une fois le socle `proposals` en place). */
export const echoV2ToolDefinitions: readonly ToolDefinition[] = [...echoV1ToolDefinitions, ...echoProposalToolDefinitions];
