/**
 * Ce dont la logique des outils de Maestro a besoin, et rien de plus.
 *
 * Les outils sont déclarés au registre du socle par `tools.ts` (`defineTool`) ; leur logique
 * (`list-*.ts`, `get-workload.ts`, `propose-*.ts`, `plan/`, `rules/`) reçoit un `MaestroToolContext`
 * construit à partir du `ToolContext` du socle :
 *
 * - `orqea` est le lecteur du socle (`OrqeaReader` de `@pod/core`) : GET seulement, et seulement
 *   les clés de route `tool: true` du catalogue `ORQEA_ROUTES`. Aucun outil Maestro ne peut écrire
 *   dans Orqea, propositions comprises : un plan est une donnée que le front exécute avec la
 *   session de l'utilisateur, jamais le Pod.
 * - Aucune identité : le jeton est dans le lecteur, invisible ici.
 */
import type { OrqeaReader } from "@pod/core";
import type { Proposal } from "@pod/proposals";
import type { z } from "zod";

export type { OrqeaReader };

/** Ce que reçoit la logique d'un outil Maestro. */
export interface MaestroToolContext {
  readonly orqea: OrqeaReader;
  /** Heure de l'appel (fixée par le registre ; injectable en test). */
  readonly now: () => Date;
  /** Langue de l'interface de l'utilisateur (résumé affiché sur la carte de confirmation). */
  readonly locale: string;
  /** Agent qui appelle l'outil : une proposition porte cet id (vérifié par le registre). */
  readonly agentId: string;
}

/**
 * Niveau d'un outil, au sens du cahier commun :
 * - `read` : lecture seule ;
 * - `propose` : construit une proposition affichable (`@pod/proposals`), n'écrit rien.
 */
export type ToolLevel = "read" | "propose";

/**
 * Codes d'échec métier renvoyés au modèle (par `ToolError`). Jamais `forbidden` (SEC-05).
 * Les pannes d'Orqea et les jetons refusés ne passent pas par ici : le registre du socle les
 * normalise (`unavailable`, `unauthorized`).
 */
export type ToolErrorCode =
  | "invalid_input"
  | "not_found"
  | "encrypted_board"
  | "invalid_plan"
  | "plan_too_large"
  | "invalid_rule"
  | "not_owner"
  | "rules_limit";

export interface ToolFailure {
  readonly ok: false;
  readonly error: ToolErrorCode;
  /** Phrase courte, en français, destinée au modèle (il la reformule pour l'utilisateur). */
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

/** Une erreur de validation d'un plan ou d'une règle, renvoyée au modèle pour qu'il corrige. */
export interface ValidationIssue {
  /** Chemin dans l'entrée de l'outil, ex. `operations[3].changes[1].member_ids[0]`. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/**
 * Résultat de la logique d'un outil `propose` : une proposition du socle (`@pod/proposals`,
 * validée par `parseProposal`), ou un échec renvoyé au modèle. Une proposition rejetée n'est
 * jamais montrée.
 */
export type ProposeOutcome =
  | { readonly kind: "proposal"; readonly proposal: Proposal }
  | { readonly kind: "rejected"; readonly failure: ToolFailure };

/** Déclaration de la logique d'un outil Maestro (branchée au registre par `tools.ts`). */
export interface MaestroTool<S extends z.ZodObject = z.ZodObject, O = unknown> {
  readonly name: string;
  readonly description: string;
  readonly level: ToolLevel;
  /** Libellé de l'indicateur d'activité. */
  readonly activity: { readonly fr: string; readonly en: string };
  /** Schéma strict des arguments fournis par le modèle. Ni identité, ni propriétaire, ni jeton. */
  readonly schema: S;
  readonly handler: (input: z.output<S>, ctx: MaestroToolContext) => Promise<O>;
}

/** Aide au typage : conserve le lien entre schéma et handler. */
export function defineMaestroTool<S extends z.ZodObject, O>(tool: MaestroTool<S, O>): MaestroTool<S, O> {
  return Object.freeze(tool);
}
