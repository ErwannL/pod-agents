/**
 * Propositions de Castor (SEC-08) : le Pod n'ouvre aucune PR et ne publie aucun commentaire. Il rend
 * l'appel exact que le front exécutera, avec la session de l'utilisateur, après « Confirmer », avec un
 * aperçu (diff, fichiers, plan) et un avertissement. Orqea revérifie tout à ce moment-là.
 */

import { MAX_PROPOSAL_BODY_BYTES, buildProposal } from "@pod/proposals";
import { z } from "zod";
import { defineTool } from "../../registry.ts";
import { castorApi } from "../api.ts";
import { castorError } from "../errors.ts";
import { MAX_PR_BODY, MAX_PR_TITLE, OPEN_PULL_REQUEST, VALIDATE_PLAN } from "../operations.ts";
import { containsSecret } from "../redact.ts";
import { agentRun, assertFinished, assertOpen, assertRunDelegated, assertSafeDiff, redacted, repoRules, runIdInput, totals } from "./common.ts";

/** Taille du diff montré dans l'aperçu ; au-delà, la carte de confirmation renvoie aux fichiers. */
const MAX_PREVIEW_DIFF = 200_000;

export function previewDiff(diff: string): string {
  return diff.length <= MAX_PREVIEW_DIFF ? diff : `${diff.slice(0, MAX_PREVIEW_DIFF)}\n… [diff tronqué : voir les fichiers]`;
}

export function assertBodySize(body: Record<string, unknown>): void {
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_PROPOSAL_BODY_BYTES) {
    throw castorError("INVALID_ARGUMENT", "Texte trop long pour une proposition : raccourcissez-le.");
  }
}

export const proposePullRequest = defineTool({
  name: "propose_pull_request",
  level: "propose",
  activity: { fr: "prépare la pull request…", en: "is preparing the pull request…" },
  description:
    "Propose à l'utilisateur d'ouvrir une pull request avec le diff du run, depuis la branche agent/* du run, jamais sur la branche par défaut. À appeler après finish_run. Rien n'est ouvert tant que l'utilisateur n'a pas confirmé dans Orqea : ne dites pas que la PR est ouverte.",
  input: z.strictObject({
    runId: runIdInput,
    title: z.string().min(3).max(MAX_PR_TITLE).describe("Titre de la PR, court et factuel."),
    body: z.string().min(1).max(MAX_PR_BODY).describe("Description de la PR en Markdown : quoi, pourquoi, tests ajoutés, points à vérifier."),
  }),
  async handler(input, tc) {
    if (containsSecret(input.title) || containsSecret(input.body)) {
      throw castorError("INVALID_ARGUMENT", "Le titre ou la description contient ce qui ressemble à un secret : refusé.");
    }
    const api = castorApi(tc);
    await assertRunDelegated(api, input.runId, tc);
    const run = await agentRun(api, input.runId);
    if (run.mode === "ci_fix") {
      throw castorError("INVALID_ARGUMENT", "Réparation de CI : la pull request existe déjà ; poussez ou proposez le commit de correction.");
    }
    if (run.mode !== "code") throw castorError("PLAN_NOT_VALIDATED", "Plan d'abord : aucune pull request avant la validation du plan.");
    assertFinished(run);
    const diff = await api.diff(run.id);
    assertSafeDiff(diff, await repoRules(api, run.id), containsSecret);

    const body = { title: input.title, body: input.body, diffDigest: diff.digest };
    assertBodySize(body);
    const proposal = buildProposal(OPEN_PULL_REQUEST, {
      agentId: tc.agentId,
      tool: "propose_pull_request",
      params: { runId: run.id, branch: run.branch, repository: run.repository.fullName },
      body,
      locale: tc.user.locale,
      now: tc.now,
      preview: {
        diff: previewDiff(diff.diff),
        files: diff.files,
        text: input.body,
        facts: {
          repository: run.repository.fullName,
          branch: run.branch,
          base: run.repository.defaultBranch,
          baseCommit: run.baseCommit,
          taskId: run.taskId,
          ...totals(diff.files),
        },
      },
      warning: "Vérifiez le diff d'abord.",
    });
    return { proposal: redacted(proposal) };
  },
});

export const proposeCodePlan = defineTool({
  name: "propose_code_plan",
  level: "propose",
  workspace: true,
  activity: { fr: "rédige le plan…", en: "is drafting the plan…" },
  description:
    "Plan d'abord : propose un plan de modification (fichiers touchés, étapes, tests) et vos questions. L'utilisateur le valide dans Orqea par « Valider le plan » ; le plan est alors commenté sur la carte, et vous ne coderez qu'à l'exécution suivante. Un nouveau plan remplace le précédent. N'écrivez aucun code avant la validation.",
  input: z.strictObject({
    runId: runIdInput,
    plan: z.string().min(1).max(8000).describe("Plan en Markdown : fichiers touchés, étapes, tests."),
    questions: z.array(z.string().min(1).max(500)).max(10).optional().describe("Questions à l'utilisateur si la carte est ambiguë."),
  }),
  async handler(input, tc) {
    const questions = input.questions ?? [];
    if (containsSecret(input.plan) || questions.some((question) => containsSecret(question))) {
      throw castorError("INVALID_ARGUMENT", "Le plan contient ce qui ressemble à un secret : refusé.");
    }
    const api = castorApi(tc);
    await assertRunDelegated(api, input.runId, tc);
    const run = await agentRun(api, input.runId);
    if (run.mode === "ci_fix") throw castorError("INVALID_ARGUMENT", "Réparation de CI en cours : pas de plan, seulement la correction de niveau 1.");
    if (run.mode !== "plan") throw castorError("INVALID_ARGUMENT", "Le plan de cette carte est déjà validé : passez au code.");
    assertOpen(run);
    const saved = await api.savePlan(run.id, { plan: input.plan, questions });

    const text = questions.length === 0 ? input.plan : `${input.plan}\n\n**Questions**\n${questions.map((q) => `- ${q}`).join("\n")}`;
    const proposal = buildProposal(VALIDATE_PLAN, {
      agentId: tc.agentId,
      tool: "propose_code_plan",
      params: { runId: run.id, taskId: run.taskId },
      body: { planId: saved.planId, planDigest: saved.digest },
      locale: tc.user.locale,
      now: tc.now,
      preview: {
        text,
        facts: { repository: run.repository.fullName, branch: run.branch, baseCommit: run.baseCommit, taskId: run.taskId },
      },
      warning: "Une fois validé, ce plan est commenté sur la carte ; Castor codera ensuite à partir de ce commit.",
    });
    return { proposal: redacted(proposal) };
  },
});
