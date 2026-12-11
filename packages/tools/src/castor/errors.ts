/**
 * Erreurs métier de Castor : un code stable (cité par le prompt), un message en français pour le
 * modèle, et l'issue au sens du socle (`denied`, `invalid_input`…). Les messages sont des textes fixes :
 * jamais le message brut d'Orqea, jamais un contenu de carte ou de dépôt.
 */

import { OrqeaError, type ToolOutcome } from "@pod/core";
import { ToolError } from "../registry.ts";

export type CastorErrorCode =
  | "INVALID_ARGUMENT"
  | "PROTECTED_PATH"
  | "BRANCH_NOT_ALLOWED"
  | "PATCH_REJECTED"
  | "RUN_CLOSED"
  | "CAP_REACHED"
  | "PLAN_NOT_VALIDATED"
  | "FINISH_REQUIRED"
  | "EMPTY_DIFF"
  | "ENCRYPTED_BOARD"
  | "OUT_OF_SCOPE"
  | "BRANCH_MOVED"
  | "DIFF_CHANGED"
  | "INVALID_STATE"
  | "DELEGATION_OUT_OF_SCOPE"
  | "UPSTREAM_ERROR";

const OUTCOMES: Record<CastorErrorCode, ToolOutcome> = {
  INVALID_ARGUMENT: "invalid_input",
  PATCH_REJECTED: "invalid_input",
  PROTECTED_PATH: "denied",
  BRANCH_NOT_ALLOWED: "denied",
  RUN_CLOSED: "denied",
  CAP_REACHED: "denied",
  PLAN_NOT_VALIDATED: "denied",
  FINISH_REQUIRED: "denied",
  EMPTY_DIFF: "denied",
  ENCRYPTED_BOARD: "denied",
  OUT_OF_SCOPE: "denied",
  BRANCH_MOVED: "denied",
  DIFF_CHANGED: "denied",
  INVALID_STATE: "denied",
  DELEGATION_OUT_OF_SCOPE: "denied",
  UPSTREAM_ERROR: "unavailable",
};

export const MESSAGES = {
  PROTECTED_PATH:
    "Chemin protégé (secrets, clés, règles .orqea/protected-paths, git ou workflows de CI) : Castor ne le modifie jamais. Si la carte l'exige, arrêtez-vous et expliquez pourquoi à l'utilisateur.",
  UNREADABLE: "Ce fichier contient des secrets (environnement, clés) : Castor ne le lit pas et ne le modifie pas.",
  ENCRYPTED_BOARD: "Cette carte est sur un board chiffré : son contenu n'est jamais consulté par les agents.",
  PLAN_NOT_VALIDATED:
    "Plan d'abord : proposez votre plan avec propose_code_plan et attendez « Valider le plan » ; vous coderez dans une exécution suivante.",
  BRANCH_NOT_ALLOWED: "Castor n'écrit que sur une branche agent/*, jamais sur la branche par défaut.",
  PATCH_REJECTED:
    "Le diff ne s'applique pas sur la version actuelle du fichier : relisez le fichier avec read_file et refaites un diff unifié exact.",
  CAP_REACHED: "Plafond de temps du run atteint : n'appelez plus d'outil. Dites à l'utilisateur ce qui a été fait et ce qui reste.",
  RUN_CLOSED: "Le run est terminé : plus aucune modification n'est possible.",
  OUT_OF_SCOPE:
    "Réparation de CI : seuls les fichiers nommés par un échec de niveau 1 du catalogue peuvent être modifiés (voir get_ci_run). N'insistez pas ; expliquez le reste à l'utilisateur.",
  BRANCH_MOVED:
    "La branche a avancé depuis le run de CI analysé : la correction n'est plus à jour. Arrêtez-vous et dites-le à l'utilisateur.",
  FINISH_REQUIRED: "Appelez d'abord finish_run avec un résumé ; la proposition vient ensuite.",
  EMPTY_DIFF: "Le run ne contient aucune modification : rien à proposer.",
  DIFF_CHANGED: "Le diff du run a changé depuis la proposition : refaites-la.",
  INVALID_STATE: "Cette action ne correspond pas à l'état du run (mode ou run de CI) : arrêtez-vous et expliquez-le.",
  INVALID_ARGUMENT: "Orqea a refusé ces arguments : vérifiez-les.",
  UPSTREAM_ERROR: "Orqea a renvoyé une réponse inattendue : arrêtez-vous et signalez-le à l'utilisateur.",
} as const;

export function castorError(code: CastorErrorCode, message: string): ToolError {
  return new ToolError(code, message, OUTCOMES[code]);
}

/** Code d'erreur d'Orqea (contrat de Castor) → erreur de Castor. Les autres codes restent au socle. */
const ORQEA_CODES: Record<string, { code: CastorErrorCode; message: string }> = {
  PROTECTED_PATH: { code: "PROTECTED_PATH", message: MESSAGES.PROTECTED_PATH },
  ENCRYPTED_BOARD: { code: "ENCRYPTED_BOARD", message: MESSAGES.ENCRYPTED_BOARD },
  PLAN_NOT_VALIDATED: { code: "PLAN_NOT_VALIDATED", message: MESSAGES.PLAN_NOT_VALIDATED },
  BRANCH_NOT_ALLOWED: { code: "BRANCH_NOT_ALLOWED", message: MESSAGES.BRANCH_NOT_ALLOWED },
  PATCH_CONFLICT: { code: "PATCH_REJECTED", message: MESSAGES.PATCH_REJECTED },
  PATCH_INVALID: { code: "PATCH_REJECTED", message: MESSAGES.PATCH_REJECTED },
  RUN_EXPIRED: { code: "CAP_REACHED", message: MESSAGES.CAP_REACHED },
  RUN_CLOSED: { code: "RUN_CLOSED", message: MESSAGES.RUN_CLOSED },
  RUN_NOT_FINISHED: { code: "FINISH_REQUIRED", message: MESSAGES.FINISH_REQUIRED },
  OUT_OF_SCOPE: { code: "OUT_OF_SCOPE", message: MESSAGES.OUT_OF_SCOPE },
  BRANCH_MOVED: { code: "BRANCH_MOVED", message: MESSAGES.BRANCH_MOVED },
  EMPTY_DIFF: { code: "EMPTY_DIFF", message: MESSAGES.EMPTY_DIFF },
  DIFF_CHANGED: { code: "DIFF_CHANGED", message: MESSAGES.DIFF_CHANGED },
  INVALID_STATE: { code: "INVALID_STATE", message: MESSAGES.INVALID_STATE },
  CI_RUN_MISMATCH: { code: "INVALID_STATE", message: MESSAGES.INVALID_STATE },
  INVALID_ARGUMENT: { code: "INVALID_ARGUMENT", message: MESSAGES.INVALID_ARGUMENT },
};

/**
 * Traduit un refus d'Orqea (400, 409, 422 avec un code du contrat) en erreur de Castor. Laisse passer
 * tout le reste (introuvable, session expirée, panne) : le registre du socle les normalise.
 */
export function translateOrqeaError(err: unknown): unknown {
  if (err instanceof OrqeaError && (err.code === "invalid_request" || err.code === "unavailable") && err.orqeaCode) {
    const known = ORQEA_CODES[err.orqeaCode];
    if (known) return castorError(known.code, known.message);
  }
  return err;
}
