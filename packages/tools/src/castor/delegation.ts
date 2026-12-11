/**
 * V3 — réparation de CI déléguée (SEC-14).
 *
 * Le registre du socle vérifie déjà la délégation de base : déclencheur différé, outil listé dans
 * `tools` et dans `writesWithoutConfirmation`, délégation frappée pour Castor. Castor y ajoute le
 * périmètre de code (`Delegation.repo`, `Delegation.branchPattern`) : une correction de CI ne part sans
 * clic que sur le dépôt délégué et sur une branche `agent/*` couverte par le motif, jamais sur la
 * branche par défaut. Orqea revérifie la délégation à l'exécution : ceci n'est qu'une première barrière.
 *
 * Ce module fournit aussi la lecture de l'événement « run de CI en échec » et le message qui amorce
 * l'exécution, pour l'exécuteur différé du socle quand il existera.
 */

import type { Delegation } from "@pod/core";
import { isAgentBranch } from "./paths.ts";

/** Outil de Castor qu'une délégation peut autoriser sans confirmation. */
export const CI_FIX_DELEGATED_TOOL = "push_ci_fix";

/** Seul motif de branches qu'une délégation de Castor peut couvrir. */
export const CI_FIX_BRANCHES = "agent/*";

export type DelegationRefusal =
  | "no_delegation"
  | "write_not_delegated"
  | "no_scope"
  | "branches_too_wide"
  | "repository_out_of_scope"
  | "branch_out_of_scope";

export type DelegationVerdict = { allowed: true } | { allowed: false; reason: DelegationRefusal };

function branchMatches(pattern: string, branch: string): boolean {
  if (pattern.endsWith("*")) return branch.startsWith(pattern.slice(0, -1));
  return branch === pattern;
}

/**
 * La correction de CI de ce run peut-elle partir sans confirmation sous cette délégation ?
 * Seulement sur le dépôt délégué, sur une branche `agent/*` couverte par le motif délégué.
 */
export function ciFixDelegationVerdict(
  delegation: Delegation | null,
  run: { repository: string; branch: string; defaultBranch: string },
): DelegationVerdict {
  const refuse = (reason: DelegationRefusal): DelegationVerdict => ({ allowed: false, reason });
  if (!delegation) return refuse("no_delegation");
  if (!delegation.writesWithoutConfirmation.includes(CI_FIX_DELEGATED_TOOL)) return refuse("write_not_delegated");
  const repo = delegation.repo ?? null;
  const pattern = delegation.branchPattern ?? null;
  if (!repo || !pattern) return refuse("no_scope");
  if (!pattern.startsWith("agent/") || pattern === "agent/" || pattern.includes("..")) return refuse("branches_too_wide");
  if (repo !== run.repository) return refuse("repository_out_of_scope");
  if (!isAgentBranch(run.branch, run.defaultBranch) || !branchMatches(pattern, run.branch)) return refuse("branch_out_of_scope");
  return { allowed: true };
}

/** Événement qui déclenche Castor sans l'utilisateur (V3) : un run de CI en échec sur la branche d'une carte. */
export interface CastorCiEvent {
  type: "ci_run.failed";
  taskId: string;
  ciRunId: string;
}

const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Lit l'événement d'exécution différée (`runEventSchema` du socle : `cardId`, `ciRunId`) ; `null` s'il
 * n'est pas un échec de CI bien formé. `taskId` est aussi accepté (même valeur que `cardId`).
 */
export function parseCastorEvent(event: unknown): CastorCiEvent | null {
  if (event === null || typeof event !== "object" || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  if (record.type !== "ci_run.failed") return null;
  if (record.taskId !== undefined && record.cardId !== undefined && String(record.taskId) !== String(record.cardId)) return null;
  const card = record.cardId ?? record.taskId;
  const taskId = typeof card === "number" ? String(card) : card;
  const ciRunId = record.ciRunId;
  if (typeof taskId !== "string" || !EVENT_ID.test(taskId)) return null;
  if (typeof ciRunId !== "string" || !EVENT_ID.test(ciRunId)) return null;
  return { type: "ci_run.failed", taskId, ciRunId };
}

/**
 * Premier message d'une exécution déclenchée par l'échec d'un run de CI. Gabarit fixe : seuls les
 * deux identifiants, déjà validés, viennent de l'événement ; rien de la carte ni des journaux.
 */
export function castorEventMessage(event: CastorCiEvent): string {
  return [
    `Événement Orqea : la CI de la branche de la carte ${event.taskId} a échoué (run de CI « ${event.ciRunId} »).`,
    "Personne n'attend de réponse en direct.",
    "Lisez l'analyse avec get_ci_run. Si des échecs ont une correction de niveau 1 du catalogue, ouvrez la réparation avec open_run (ciRunId), corrigez-les par le plus petit patch, terminez avec finish_run, puis poussez la correction avec push_ci_fix si la délégation l'autorise, sinon proposez-la avec propose_ci_fix.",
    "Sinon, n'écrivez rien : expliquez le problème dans le résumé de finish_run, ou dans votre réponse si aucun run n'est ouvert.",
  ].join(" ");
}
