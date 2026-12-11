/**
 * Propositions de Castor (SEC-08) : le Pod n'ouvre aucune PR et ne publie aucun commentaire.
 * Il rend l'appel exact que le front exécutera, avec la session de l'utilisateur, après un clic
 * sur « Confirmer ». Orqea revérifie tout à ce moment-là (chemins protégés, branche, diff).
 */

import { FRONT_ROUTES } from "../orqea-api.js";
import { isAgentBranch, isProtectedPath, normalizeRepoPath } from "../paths.js";
import { containsSecret } from "../redact.js";
import { fail, ok, type CastorProposal, type CastorToolSpec } from "../types.js";
import { ensureRun, fromApiError, TASK_ID_SCHEMA } from "./common.js";

export const proposePullRequestTool: CastorToolSpec = {
  name: "propose_pull_request",
  description:
    "Propose à l'utilisateur d'ouvrir une pull request avec le diff du run, sur la branche agent/* du run, jamais sur la branche par défaut. À appeler après finish. Rien n'est ouvert tant que l'utilisateur n'a pas confirmé dans Orqea.",
  inputSchema: {
    type: "object",
    properties: {
      taskId: TASK_ID_SCHEMA,
      title: { type: "string", minLength: 3, maxLength: 120, description: "Titre de la PR, court et factuel." },
      body: {
        type: "string",
        minLength: 1,
        maxLength: 8000,
        description: "Description de la PR en Markdown : quoi, pourquoi, tests ajoutés, points à vérifier.",
      },
    },
    required: ["taskId", "title", "body"],
    additionalProperties: false,
  },
  level: "propose",
  effect: "proposal",
  since: "v1",
  async handler(args, deps) {
    const taskId = args.taskId as string;
    const title = args.title as string;
    const body = args.body as string;
    const { session } = deps;
    if (!session.run) {
      return fail("FINISH_REQUIRED", "Aucun run en cours : modifiez d'abord le dépôt avec apply_patch, puis appelez finish.");
    }
    if (session.run.taskId !== taskId) {
      return fail("OTHER_TASK", `Cette exécution travaille sur la carte ${session.run.taskId}.`);
    }
    if (session.run.mode === "ci_fix") {
      return fail("INVALID_ARGUMENT", "Réparation de CI : la pull request existe déjà ; proposez le commit de correction avec propose_ci_fix.");
    }
    if (session.run.mode !== "code") {
      return fail("PLAN_NOT_VALIDATED", "Plan d'abord : aucune pull request avant la validation du plan.");
    }
    if (session.state !== "finished" || session.outcome === null || session.outcome.outcome === "cap_reached") {
      return fail("FINISH_REQUIRED", "Appelez d'abord finish avec un résumé ; la PR se propose ensuite.");
    }
    const { run } = session;
    if (!isAgentBranch(run.branch, run.repository.defaultBranch)) {
      deps.log.log({ event: "castor.guard", guard: "branch", tool: "propose_pull_request" });
      return fail("BRANCH_NOT_ALLOWED", "Branche hors agent/* : Castor ne propose pas cette pull request.");
    }
    if (containsSecret(title) || containsSecret(body)) {
      return fail("INVALID_ARGUMENT", "Le titre ou la description contient ce qui ressemble à un secret : refusé.");
    }

    const diff = await deps.api.getDiff(run.runId);
    if (!diff.ok) return fromApiError(diff);
    if (diff.value.files.length === 0) return fail("EMPTY_DIFF", "Le run ne contient aucune modification : pas de PR à proposer.");
    for (const file of diff.value.files) {
      const path = normalizeRepoPath(file.path);
      if (!path.ok || isProtectedPath(path.path, run.protectedPatterns)) {
        deps.log.log({ event: "castor.guard", guard: "protected_path", tool: "propose_pull_request" });
        return fail(
          "PROTECTED_PATH",
          "Le diff du run touche un chemin protégé : la pull request est refusée. Signalez-le à l'utilisateur.",
        );
      }
    }
    if (containsSecret(diff.value.diff)) {
      deps.log.log({ event: "castor.guard", guard: "secret_redacted", tool: "propose_pull_request" });
      return fail("PATCH_REJECTED", "Le diff du run contient ce qui ressemble à un secret : la pull request est refusée.");
    }

    const additions = diff.value.files.reduce((sum, file) => sum + file.additions, 0);
    const deletions = diff.value.files.reduce((sum, file) => sum + file.deletions, 0);
    const proposal: CastorProposal = {
      kind: "castor.open_pull_request",
      agent: "castor",
      title: "Ouvrir une pull request",
      call: {
        method: "POST",
        path: FRONT_ROUTES.createPullRequest(run.runId),
        body: { title, body, diffDigest: diff.value.digest },
      },
      preview: {
        taskId: run.taskId,
        repository: run.repository.fullName,
        branch: run.branch,
        base: run.repository.defaultBranch,
        baseCommit: run.baseCommit,
        title,
        body,
        files: diff.value.files,
        additions,
        deletions,
      },
      warning: "Vérifiez le diff d'abord.",
    };
    session.proposals.push(proposal);
    return ok(
      {
        proposed: true,
        branch: run.branch,
        files: diff.value.files.length,
        message:
          "Proposition affichée à l'utilisateur avec le diff. La pull request ne sera ouverte qu'après sa confirmation : ne dites pas qu'elle est ouverte.",
      },
      proposal,
    );
  },
};

export const proposeCodePlanTool: CastorToolSpec = {
  name: "propose_code_plan",
  description:
    "Plan d'abord : propose un plan de modification (fichiers touchés, étapes, tests) et vos questions. L'utilisateur le valide dans Orqea par « Valider le plan » ; le plan est alors commenté sur la carte, et vous ne coderez qu'à l'exécution suivante. Un nouveau plan remplace le précédent. N'écrivez aucun code avant la validation.",
  inputSchema: {
    type: "object",
    properties: {
      taskId: TASK_ID_SCHEMA,
      plan: { type: "string", minLength: 1, maxLength: 8000, description: "Plan en Markdown : fichiers touchés, étapes, tests." },
      questions: {
        type: "array",
        maxItems: 10,
        items: { type: "string", minLength: 1, maxLength: 500 },
        description: "Questions à l'utilisateur si la carte est ambiguë.",
      },
    },
    required: ["taskId", "plan"],
    additionalProperties: false,
  },
  level: "propose",
  effect: "proposal",
  since: "v2",
  async handler(args, deps) {
    const taskId = args.taskId as string;
    const plan = args.plan as string;
    const questions = Array.isArray(args.questions) ? (args.questions as string[]) : [];
    if (containsSecret(plan) || questions.some((question) => containsSecret(question))) {
      return fail("INVALID_ARGUMENT", "Le plan contient ce qui ressemble à un secret : refusé.");
    }
    const run = await ensureRun(deps, taskId, "propose_code_plan");
    if (!run.ok) return run.result;
    if (run.run.mode === "ci_fix") {
      return fail("INVALID_ARGUMENT", "Réparation de CI en cours : pas de plan, seulement la correction de niveau 1.");
    }
    if (run.run.mode !== "plan") {
      return fail("INVALID_ARGUMENT", "Le plan de cette carte est déjà validé : passez au code.");
    }
    if (deps.session.state === "finished") return fail("RUN_CLOSED", "Le run est terminé.");
    const saved = await deps.api.savePlan(run.run.runId, { plan, questions });
    if (!saved.ok) return fromApiError(saved);
    run.run.planStatus = "proposed";
    const proposal: CastorProposal = {
      kind: "castor.validate_plan",
      agent: "castor",
      title: "Valider le plan",
      call: {
        method: "POST",
        path: FRONT_ROUTES.validatePlan(run.run.runId),
        body: { planId: saved.value.planId, planDigest: saved.value.digest },
      },
      preview: {
        taskId: run.run.taskId,
        repository: run.run.repository.fullName,
        branch: run.run.branch,
        baseCommit: run.run.baseCommit,
        plan,
        questions,
      },
      warning: "Une fois validé, ce plan est commenté sur la carte ; Castor codera ensuite à partir de ce commit.",
    };
    deps.session.proposals.push(proposal);
    return ok(
      {
        proposed: true,
        message:
          "Plan affiché à l'utilisateur. Il sera commenté sur la carte quand l'utilisateur cliquera sur « Valider le plan ». Terminez avec finish.",
      },
      proposal,
    );
  },
};
