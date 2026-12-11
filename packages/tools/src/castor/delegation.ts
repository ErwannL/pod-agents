/**
 * V3 — réparation de CI déléguée (SEC-14).
 *
 * Deux briques du socle manquent encore : l'exécution différée (déclencheur `event`, avec une
 * délégation frappée par Orqea) et l'exécution d'une proposition sans confirmation sous délégation.
 * Castor fournit ici ce qui ne dépend que de lui, en fonctions pures :
 * - la politique qui dit si une proposition de Castor peut partir sans confirmation sous une
 *   délégation donnée : seulement un commit de correction de CI, sur le dépôt délégué, sur une
 *   branche `agent/*` ;
 * - la lecture de l'événement « run de CI en échec » et le message qui amorce l'exécution.
 * Les interfaces attendues du socle sont dans `agents/castor/types/socle-attendu.d.ts`.
 * Orqea revérifie la délégation à l'exécution : cette politique n'est qu'une première barrière.
 */

import { isAgentBranch } from "./paths.js";
import type { CastorProposal } from "./types.js";

/** Écriture que l'utilisateur peut déléguer à Castor : pousser une correction de CI de niveau 1. */
export const CI_FIX_WRITE = "castor.push_ci_fix";

/** Seul motif de branches qu'une délégation de Castor peut couvrir. */
export const CI_FIX_BRANCHES = "agent/*";

/**
 * Délégation telle que Castor l'attend : celle du socle (`agentId`, `tools`,
 * `writesWithoutConfirmation`), plus le périmètre de dépôt et de branches que la V3 exige.
 */
export interface CastorDelegation {
  readonly agentId: string;
  readonly tools: readonly string[];
  readonly writesWithoutConfirmation: readonly string[];
  readonly scope?: {
    readonly repositories: readonly string[];
    readonly branches: readonly string[];
  } | null;
}

export type DelegationRefusal =
  | "no_delegation"
  | "other_agent"
  | "not_delegable"
  | "write_not_delegated"
  | "tool_not_delegated"
  | "no_scope"
  | "branches_too_wide"
  | "repository_out_of_scope"
  | "branch_out_of_scope"
  | "unexpected_call";

export type DelegationVerdict = { allowed: true } | { allowed: false; reason: DelegationRefusal };

const PUSH_CI_FIX_PATH = /^\/api\/agent-runs\/[A-Za-z0-9_%-]{1,128}\/push-ci-fix$/;

function branchMatches(pattern: string, branch: string): boolean {
  if (pattern.endsWith("*")) return branch.startsWith(pattern.slice(0, -1));
  return branch === pattern;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Une proposition de Castor peut-elle être exécutée sans confirmation sous cette délégation ?
 * Jamais une pull request ni un plan : seulement `castor.push_ci_fix`, sur un dépôt du périmètre,
 * sur une branche `agent/*` (jamais la branche par défaut).
 */
export function ciFixDelegationVerdict(delegation: CastorDelegation | null | undefined, proposal: CastorProposal): DelegationVerdict {
  const refuse = (reason: DelegationRefusal): DelegationVerdict => ({ allowed: false, reason });
  if (!delegation) return refuse("no_delegation");
  if (delegation.agentId !== "castor") return refuse("other_agent");
  if (proposal.kind !== CI_FIX_WRITE || proposal.agent !== "castor") return refuse("not_delegable");
  if (!delegation.writesWithoutConfirmation.includes(CI_FIX_WRITE)) return refuse("write_not_delegated");
  if (!delegation.tools.includes("propose_ci_fix")) return refuse("tool_not_delegated");
  const scope = delegation.scope;
  if (!scope || scope.repositories.length === 0 || scope.branches.length === 0) return refuse("no_scope");
  if (scope.branches.some((pattern) => !pattern.startsWith("agent/") || pattern === "agent/")) return refuse("branches_too_wide");
  if (proposal.call.method !== "POST" || !PUSH_CI_FIX_PATH.test(proposal.call.path)) return refuse("unexpected_call");

  const repository = text(proposal.preview.repository);
  const branch = text(proposal.preview.branch);
  const base = text(proposal.preview.base);
  if (!repository || !scope.repositories.includes(repository)) return refuse("repository_out_of_scope");
  if (!isAgentBranch(branch, base || undefined) || !scope.branches.some((pattern) => branchMatches(pattern, branch))) {
    return refuse("branch_out_of_scope");
  }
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
 * Lit l'événement passé par le socle ; `null` s'il n'est pas un échec de CI bien formé.
 * La carte peut s'appeler `taskId` (contrat de Castor) ou `cardId` (schéma d'événement du socle).
 */
export function parseCastorEvent(event: unknown): CastorCiEvent | null {
  if (event === null || typeof event !== "object" || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  if (record.type !== "ci_run.failed") return null;
  const card = record.taskId ?? record.cardId;
  if (record.taskId !== undefined && record.cardId !== undefined && String(record.taskId) !== String(record.cardId)) return null;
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
    "Lisez l'analyse avec get_ci_run. Si des échecs ont une correction de niveau 1 du catalogue, corrigez-les par le plus petit patch, terminez avec finish, puis proposez le commit avec propose_ci_fix.",
    "Sinon, n'écrivez rien : expliquez le problème dans le résumé de finish.",
  ].join(" ");
}
