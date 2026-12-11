/**
 * Outils qui n'écrivent que dans la copie de travail jetable du run, côté Orqea :
 * `apply_patch` (un fichier à la fois) et `finish` (clôture et issue du run).
 * Rien ne sort du run sans une proposition confirmée par l'utilisateur.
 */

import { parseSingleFileDiff } from "../diff.js";
import { isProtectedPath, normalizeRepoPath } from "../paths.js";
import { containsSecret } from "../redact.js";
import type { OutcomeReason, RunOutcome } from "../session.js";
import { fail, ok, type CastorToolSpec } from "../types.js";
import { ensureRun, fromApiError, PATH_SCHEMA, TASK_ID_SCHEMA } from "./common.js";

const PROTECTED_MESSAGE =
  "Chemin protégé (secrets, clés, règles .orqea/protected-paths, git ou workflows de CI) : Castor ne le modifie jamais. Si la carte l'exige, arrêtez-vous et expliquez pourquoi à l'utilisateur.";

export const applyPatchTool: CastorToolSpec = {
  name: "apply_patch",
  description:
    "Modifie UN fichier dans la copie de travail du run avec un diff unifié (en-têtes --- a/chemin et +++ b/chemin, puis blocs @@ avec quelques lignes de contexte). Pour créer un fichier : --- /dev/null ; pour le supprimer : +++ /dev/null. Un appel par fichier. Les fichiers protégés sont refusés. En plan d'abord, refusé tant que le plan n'est pas validé. En réparation de CI, seuls les fichiers des échecs de niveau 1 sont modifiables.",
  inputSchema: {
    type: "object",
    properties: {
      taskId: TASK_ID_SCHEMA,
      path: PATH_SCHEMA,
      diff: {
        type: "string",
        minLength: 1,
        maxLength: 200_000,
        description: "Diff unifié qui ne touche que « path ».",
      },
    },
    required: ["taskId", "path", "diff"],
    additionalProperties: false,
  },
  level: "read",
  effect: "workspace",
  since: "v1",
  async handler(args, deps) {
    const taskId = args.taskId as string;
    const diffText = args.diff as string;
    const normalized = normalizeRepoPath(args.path as string);
    if (!normalized.ok) return fail("INVALID_ARGUMENT", `Chemin refusé : ${normalized.reason}.`);
    const path = normalized.path;
    if (isProtectedPath(path)) {
      deps.log.log({ event: "castor.guard", guard: "protected_path", tool: "apply_patch" });
      return fail("PROTECTED_PATH", PROTECTED_MESSAGE);
    }
    if (new TextEncoder().encode(diffText).length > deps.config.maxPatchBytes) {
      return fail("INVALID_ARGUMENT", "Diff trop volumineux : découpez le changement en plusieurs patchs plus petits.");
    }
    const parsed = parseSingleFileDiff(diffText, path);
    if (!parsed.ok) return fail("INVALID_ARGUMENT", `Diff refusé : ${parsed.reason}.`);
    if (containsSecret(parsed.diff.addedText)) {
      deps.log.log({ event: "castor.guard", guard: "secret_redacted", tool: "apply_patch" });
      return fail(
        "PATCH_REJECTED",
        "Le patch ajoute ce qui ressemble à un secret (jeton, clé, mot de passe dans une URL) : refusé. N'écrivez jamais de secret dans le code.",
      );
    }

    const run = await ensureRun(deps, taskId, "apply_patch");
    if (!run.ok) return run.result;
    if (deps.session.state === "finished") return fail("RUN_CLOSED", "Le run est terminé : plus aucune modification n'est possible.");
    if (isProtectedPath(path, run.run.protectedPatterns)) {
      deps.log.log({ event: "castor.guard", guard: "protected_path", tool: "apply_patch" });
      return fail("PROTECTED_PATH", PROTECTED_MESSAGE);
    }
    if (run.run.mode === "plan") {
      return fail(
        "PLAN_NOT_VALIDATED",
        "Plan d'abord : proposez votre plan avec propose_code_plan ; vous coderez après « Valider le plan ».",
      );
    }
    if (run.run.mode === "ci_fix" && !(deps.session.ci?.files ?? []).includes(path)) {
      deps.log.log({ event: "castor.guard", guard: "ci_scope", tool: "apply_patch" });
      return fail(
        "OUT_OF_SCOPE",
        "Réparation de CI : seuls les fichiers nommés par un échec de niveau 1 du catalogue peuvent être modifiés (voir get_ci_run). N'insistez pas ; expliquez le reste à l'utilisateur.",
      );
    }

    const result = await deps.api.applyPatch(run.run.runId, { path, diff: diffText });
    if (!result.ok) {
      if (result.code === "PROTECTED_PATH") deps.log.log({ event: "castor.guard", guard: "protected_path", tool: "apply_patch" });
      return fromApiError(result);
    }
    deps.session.patchesApplied += 1;
    return ok({
      applied: true,
      path: result.value.path,
      operation: result.value.operation,
      additions: result.value.additions,
      deletions: result.value.deletions,
    });
  },
};

export const finishTool: CastorToolSpec = {
  name: "finish",
  description:
    "Termine le run avec un résumé destiné à l'utilisateur : ce qui a été changé, pourquoi, et ce qui reste à vérifier. Indiquez « partial » si la carte n'est pas entièrement traitée. Ensuite, proposez la pull request avec propose_pull_request.",
  inputSchema: {
    type: "object",
    properties: {
      taskId: TASK_ID_SCHEMA,
      summary: { type: "string", minLength: 1, maxLength: 4000, description: "Résumé en français, sans secret." },
      status: {
        type: "string",
        enum: ["complete", "partial"],
        description: "« complete » si la carte est traitée, « partial » sinon.",
      },
    },
    required: ["taskId", "summary", "status"],
    additionalProperties: false,
  },
  level: "read",
  effect: "workspace",
  since: "v1",
  async handler(args, deps) {
    const taskId = args.taskId as string;
    const { session } = deps;
    if (!session.run) {
      return ok({ recorded: false, message: "Aucun run ouvert pour cette exécution : rien à clôturer." });
    }
    if (session.run.taskId !== taskId) {
      return fail("OTHER_TASK", `Cette exécution travaille sur la carte ${session.run.taskId}.`);
    }
    if (session.state === "finished") return fail("RUN_CLOSED", "Le run est déjà terminé.");

    let outcome: RunOutcome;
    let reason: OutcomeReason;
    if (session.run.mode === "plan") {
      const proposed = session.run.planStatus !== "none";
      outcome = proposed ? "succeeded" : "partial";
      reason = proposed ? "plan_proposed" : "finished_partial";
    } else if (args.status === "complete") {
      outcome = "succeeded";
      reason = "finished";
    } else {
      outcome = "partial";
      reason = "finished_partial";
    }

    const finished = await deps.api.finishRun(session.run.runId, {
      outcome,
      reason,
      summary: args.summary as string,
    });
    if (!finished.ok) return fromApiError(finished);
    session.state = "finished";
    session.outcome = { outcome, reason, recorded: finished.value.recorded };
    deps.log.log({
      event: "castor.run.outcome",
      outcome,
      reason,
      durationMs: Math.max(0, deps.now() - session.startedAt),
      patches: session.patchesApplied,
      toolCalls: session.toolCalls,
      recorded: finished.value.recorded,
    });

    if (session.run.mode === "plan") {
      return ok({ finished: true, outcome, message: "Plan transmis : attendez que l'utilisateur le valide." });
    }
    const fixing = session.run.mode === "ci_fix";
    const diff = await deps.api.getDiff(session.run.runId);
    if (!diff.ok) return ok({ finished: true, outcome });
    return ok({
      finished: true,
      outcome,
      files: diff.value.files,
      next:
        diff.value.files.length === 0
          ? fixing
            ? "Aucune modification dans le run : pas de correction à proposer."
            : "Aucune modification dans le run : pas de pull request à proposer."
          : fixing
            ? "Proposez maintenant le commit de correction avec propose_ci_fix (message de commit)."
            : "Proposez maintenant la pull request avec propose_pull_request (titre et description).",
    });
  },
};
