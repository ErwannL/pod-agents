/**
 * Briques communes aux outils de Castor : ouverture paresseuse du run, traduction des erreurs
 * d'Orqea en erreurs d'outil, schémas partagés.
 */

import type { ApiResult, RunView } from "../orqea-api.js";
import { isAgentBranch, protectedRulesToGlobs } from "../paths.js";
import type { RunInfo } from "../session.js";
import { fail, type CastorToolDeps, type CastorToolResult, type JsonSchemaString } from "../types.js";

export const TASK_ID_SCHEMA: JsonSchemaString = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,64}$",
  description: "Identifiant de la carte Orqea sur laquelle vous travaillez (par exemple « 123 »).",
};

export const PATH_SCHEMA: JsonSchemaString = {
  type: "string",
  minLength: 1,
  maxLength: 512,
  description: "Chemin relatif à la racine du dépôt, par exemple « src/export/csv.ts ».",
};

export const NOT_FOUND_MESSAGE =
  "Introuvable : la carte n'existe pas, vous n'y avez pas accès, ou son board n'est lié à aucun dépôt.";

/** Traduit un échec d'appel Orqea en résultat d'outil. Ne recopie jamais le message brut d'Orqea. */
export function fromApiError(result: Extract<ApiResult<unknown>, { ok: false }>): CastorToolResult {
  switch (result.code) {
    case "not_found":
      return fail("not_found", NOT_FOUND_MESSAGE);
    case "PROTECTED_PATH":
      return fail(
        "PROTECTED_PATH",
        "Chemin protégé : Orqea refuse toute modification de ce fichier (règles du dépôt). Ne le modifiez pas ; si la carte l'exige, arrêtez-vous et expliquez pourquoi à l'utilisateur.",
      );
    case "ENCRYPTED_BOARD":
      return fail(
        "ENCRYPTED_BOARD",
        "Cette carte est sur un board chiffré : son contenu n'est jamais consulté par les agents.",
      );
    case "PLAN_NOT_VALIDATED":
      return fail(
        "PLAN_NOT_VALIDATED",
        "Le plan n'est pas encore validé : proposez-le avec propose_code_plan et attendez « Valider le plan ».",
      );
    case "BRANCH_NOT_ALLOWED":
      return fail("BRANCH_NOT_ALLOWED", "Castor n'écrit que sur une branche agent/*, jamais sur la branche par défaut.");
    case "PATCH_CONFLICT":
    case "PATCH_INVALID":
      return fail(
        "PATCH_REJECTED",
        "Le diff ne s'applique pas sur la version actuelle du fichier : relisez le fichier avec read_file et refaites un diff unifié exact.",
      );
    case "RUN_EXPIRED":
      return fail("CAP_REACHED", "Plafond de temps du run atteint : arrêtez-vous et résumez ce qui a été fait.");
    case "RUN_CLOSED":
      return fail("RUN_CLOSED", "Le run est terminé : plus aucune modification n'est possible.");
    case "unauthorized":
    case "HTTP_401":
      return fail("SESSION_EXPIRED", "La session de l'utilisateur a expiré ou a été révoquée : rien n'a été lu. Demandez-lui de relancer Castor.");
    default:
      return fail("UPSTREAM_ERROR", "Orqea n'a pas pu traiter la demande. Réessayez plus tard ou arrêtez-vous en le disant.");
  }
}

function toRunInfo(run: RunView, protectedPatterns: string[]): RunInfo {
  return {
    protectedPatterns,
    runId: run.id,
    taskId: run.taskId,
    mode: run.mode,
    branch: run.branch,
    baseCommit: run.baseCommit,
    repository: run.repository,
    planStatus: run.planStatus,
  };
}

/**
 * Renvoie le run de l'exécution, en l'ouvrant au premier accès au dépôt.
 * Une exécution de Castor ne travaille que sur une carte : le dépôt est celui du board de cette carte.
 */
export async function ensureRun(
  deps: CastorToolDeps,
  taskId: string,
  tool: string,
): Promise<{ ok: true; run: RunInfo } | { ok: false; result: CastorToolResult }> {
  const { session } = deps;
  if (session.run) {
    if (session.run.taskId !== taskId) {
      deps.log.log({ event: "castor.guard", guard: "other_task", tool });
      return {
        ok: false,
        result: fail(
          "OTHER_TASK",
          `Cette exécution travaille déjà sur la carte ${session.run.taskId} : une seule carte par exécution. Proposez à l'utilisateur d'ouvrir Castor sur l'autre carte.`,
        ),
      };
    }
    return { ok: true, run: session.run };
  }

  let mode: "code" | "plan" = "code";
  let planId: string | undefined;
  if (deps.config.planFirst) {
    const task = await deps.api.getTask(taskId);
    if (!task.ok) return { ok: false, result: fromApiError(task) };
    if (task.value.castorPlan.status === "validated" && task.value.castorPlan.planId) {
      planId = task.value.castorPlan.planId;
    } else {
      mode = "plan";
    }
  }

  const opened = await deps.api.openRun(planId ? { taskId, mode, planId } : { taskId, mode });
  if (!opened.ok) return { ok: false, result: fromApiError(opened) };
  const run = opened.value;
  if (run.taskId !== taskId) {
    return { ok: false, result: fail("UPSTREAM_ERROR", "Orqea a renvoyé un run pour une autre carte : arrêt par sécurité.") };
  }
  if (!isAgentBranch(run.branch, run.repository.defaultBranch)) {
    deps.log.log({ event: "castor.guard", guard: "branch", tool });
    return {
      ok: false,
      result: fail(
        "BRANCH_NOT_ALLOWED",
        "Orqea propose une branche de travail hors agent/* : Castor refuse d'y travailler. Signalez-le à l'utilisateur.",
      ),
    };
  }
  if (run.status !== "open") {
    return { ok: false, result: fail("RUN_CLOSED", "Le run de cette carte est déjà terminé.") };
  }
  // Règles du dépôt, lues une fois : elles ne font que s'ajouter aux motifs locaux.
  const rules = await deps.api.readFile(run.id, { path: ".orqea/protected-paths", startLine: 1, endLine: 1000 });
  session.run = toRunInfo(run, rules.ok ? protectedRulesToGlobs(rules.value.content) : []);
  session.state = "open";
  deps.log.log({ event: "castor.run.opened", mode: run.mode });
  return { ok: true, run: session.run };
}

export function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const base = typeof value === "number" && Number.isInteger(value) ? value : fallback;
  return Math.min(max, Math.max(min, base));
}
