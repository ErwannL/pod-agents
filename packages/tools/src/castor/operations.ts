/**
 * Opérations proposables de Castor (format `@pod/proposals`, SEC-08) : l'appel EXACT que le front
 * exécute avec la session de l'utilisateur après « Confirmer ». Le Pod ne les exécute jamais, sauf
 * `castor.push_ci_fix` sous une délégation qui l'autorise (outil `push_ci_fix`, niveau `delegated`).
 * Orqea revérifie tout à l'exécution (chemins protégés, branche agent/*, empreinte du diff).
 */

import { defineOperation } from "@pod/proposals";
import { z } from "zod";

const DIGEST = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const ID = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const MAX_PR_TITLE = 120;
export const MAX_PR_BODY = 8_000;
export const MAX_COMMIT_MESSAGE = 200;

export const OPEN_PULL_REQUEST = defineOperation({
  key: "castor.open_pull_request",
  method: "POST",
  path: "/api/agent-runs/:runId/create-pr",
  body: z.strictObject({
    title: z.string().min(3).max(MAX_PR_TITLE),
    body: z.string().min(1).max(MAX_PR_BODY),
    diffDigest: DIGEST,
  }),
  summary: (p: { runId: string; branch: string; repository: string }, b: { title: string }) =>
    `Ouvrir la pull request « ${b.title} » depuis ${p.branch} sur ${p.repository}`,
});

export const VALIDATE_PLAN = defineOperation({
  key: "castor.validate_plan",
  method: "POST",
  path: "/api/agent-runs/:runId/validate-plan",
  body: z.strictObject({ planId: ID, planDigest: DIGEST }),
  summary: (p: { runId: string; taskId: string }) => `Valider le plan de Castor pour la carte ${p.taskId} (il sera commenté sur la carte)`,
});

export const PUSH_CI_FIX = defineOperation({
  key: "castor.push_ci_fix",
  method: "POST",
  path: "/api/agent-runs/:runId/push-ci-fix",
  body: z.strictObject({
    ciRunId: ID,
    diffDigest: DIGEST,
    commitMessage: z.string().min(3).max(MAX_COMMIT_MESSAGE),
  }),
  summary: (p: { runId: string; branch: string }, b: { commitMessage: string }) =>
    `Pousser le commit de correction « ${b.commitMessage} » sur ${p.branch}`,
});
