/**
 * Ce dont les outils de Maestro ont besoin, et rien de plus.
 *
 * Les outils de `packages/tools/src/maestro/` ne dépendent d'aucun type du socle : ils déclarent
 * ici leur contrat minimal, et l'adaptateur `agents/maestro/src/socle.ts` le relie au socle réel
 * (registre d'outils, client Orqea, contexte utilisateur). Brancher le socle ne touche donc que
 * cet adaptateur.
 *
 * Point de sécurité central : le client Orqea vu par un outil Maestro n'a **que** `get`.
 * Aucun outil Maestro ne peut écrire dans Orqea, propositions comprises : un plan est une donnée
 * que le front exécute avec le jeton de l'utilisateur, jamais le Pod.
 */
import type { z } from "zod";

/** Valeur admise dans une chaîne de requête. `undefined` = paramètre omis. */
export type QueryValue = string | number | boolean | undefined;

/** Client Orqea en lecture seule, déjà lié au jeton `pod` de l'utilisateur (que l'outil ne voit jamais). */
export interface OrqeaReader {
  /**
   * `GET <base><path>?<query>` ; renvoie le JSON décodé.
   * Lève `OrqeaHttpError` pour toute réponse non 2xx, `OrqeaUnavailableError` si Orqea ne répond pas.
   */
  get(path: string, query?: Readonly<Record<string, QueryValue>>): Promise<unknown>;
}

/** Réponse HTTP non 2xx d'Orqea. Le corps n'est gardé que pour son `code` éventuel (jamais journalisé). */
export class OrqeaHttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code?: string) {
    super(`Orqea a répondu ${status}${code ? ` (${code})` : ""}`);
    this.name = "OrqeaHttpError";
    this.status = status;
    this.code = code;
  }
}

/** Orqea injoignable, délai dépassé, réponse illisible. */
export class OrqeaUnavailableError extends Error {
  constructor(message = "Orqea ne répond pas") {
    super(message);
    this.name = "OrqeaUnavailableError";
  }
}

/** Ce que reçoit le handler d'un outil Maestro. Aucune identité : elle est dans le client. */
export interface MaestroToolContext {
  readonly orqea: OrqeaReader;
  /** Horloge injectable (tests, évaluations reproductibles). */
  readonly now: () => Date;
  /** Générateur d'identifiants de proposition (UUID en production). */
  readonly newId: () => string;
}

/**
 * Niveau d'un outil, au sens du cahier commun :
 * - `read` : lecture seule ;
 * - `propose` : construit une proposition affichable, n'écrit rien.
 */
export type ToolLevel = "read" | "propose";

/** Codes d'échec renvoyés au modèle. Jamais `forbidden` (SEC-05). */
export type ToolErrorCode =
  | "invalid_input"
  | "not_found"
  | "encrypted_board"
  | "unauthorized"
  | "orqea_unavailable"
  | "invalid_plan"
  | "invalid_rule"
  | "not_owner"
  | "rules_limit";

export interface ToolFailure {
  readonly ok: false;
  readonly error: ToolErrorCode;
  /** Phrase courte, en français, destinée au modèle (il la reformule pour l'utilisateur). */
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
  readonly now?: string;
}

/** Une erreur de validation d'un plan ou d'une règle, renvoyée au modèle pour qu'il corrige. */
export interface ValidationIssue {
  /** Chemin dans l'entrée de l'outil, ex. `operations[3].changes[1].member_ids[0]`. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/**
 * Résultat d'un outil `propose` : ce que voit le modèle (`forModel`) et, si la proposition est
 * valide, ce que le front affiche (`proposal`). Une proposition invalide n'a pas de `proposal` :
 * elle n'est jamais montrée.
 */
export type ProposeOutcome<P> =
  | { readonly kind: "proposal"; readonly proposal: P; readonly forModel: unknown }
  | { readonly kind: "rejected"; readonly forModel: ToolFailure };

/** Déclaration d'un outil Maestro, indépendante du socle. */
export interface MaestroTool<I = unknown, O = unknown> {
  readonly name: string;
  readonly description: string;
  readonly level: ToolLevel;
  /** Schéma des arguments fournis par le modèle. Ne contient ni identité, ni propriétaire, ni jeton. */
  readonly schema: z.ZodType<I>;
  readonly handler: (input: I, ctx: MaestroToolContext) => Promise<O>;
}

/** Un outil Maestro quelconque (registre, adaptateur, tests). */
export interface AnyMaestroTool {
  readonly name: string;
  readonly description: string;
  readonly level: ToolLevel;
  readonly schema: z.ZodType;
  readonly handler: (input: never, ctx: MaestroToolContext) => Promise<unknown>;
}

/** Aide au typage : conserve le lien entre schéma et handler. */
export function defineMaestroTool<S extends z.ZodType, O>(tool: {
  name: string;
  description: string;
  level: ToolLevel;
  schema: S;
  handler: (input: z.output<S>, ctx: MaestroToolContext) => Promise<O>;
}): MaestroTool<z.output<S>, O> {
  return tool as MaestroTool<z.output<S>, O>;
}
