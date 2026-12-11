// `@pod/proposals` : format d'une action proposée par un agent (SEC-08).
//
// Une proposition est L'APPEL EXACT que le front exécutera, avec le jeton de l'utilisateur, après
// un clic sur « Confirmer ». Le Pod n'exécute jamais une proposition (mode interactif V2).
// La carte de confirmation affiche `summary` ET `call` : ce qui est montré est ce qui part.
//
// Règles du format :
// - méthode POST, PUT ou PATCH seulement : jamais DELETE (on propose d'archiver, pas de supprimer) ;
// - chemin sous `/api/`, construit depuis un modèle d'opération (aucun chemin libre venu du modèle) ;
// - corps validé par le schéma de l'opération, 20 Ko au plus ;
// - durée de vie bornée (`expiresAt`) : une absence de réponse n'exécute rien ;
// - facultatifs : un aperçu (`preview` : diff, fichiers, texte, faits courts) et un avertissement
//   (`warning`, ex. « Vérifiez le diff d'abord. »), affichés sur la carte de confirmation. Ils ne
//   changent jamais l'appel : ce qui part reste `call`.
//
// Kéa V1 n'enregistre aucun outil `propose_*` ; ce paquet prépare Kéa V2, Maestro et Écho V2.

import { randomUUID } from "node:crypto";
import { z } from "zod";

export const PROPOSAL_VERSION = 1 as const;
export const MAX_PROPOSAL_BODY_BYTES = 20_000;
export const DEFAULT_PROPOSAL_TTL_MS = 15 * 60_000;
/** Taille maximale de l'aperçu (diff compris), en octets. */
export const MAX_PROPOSAL_PREVIEW_BYTES = 256_000;

export type ProposalMethod = "POST" | "PUT" | "PATCH";

export interface ProposedCall {
  method: ProposalMethod;
  /** Chemin relatif à l'origine d'Orqea, ex. `/api/cards/42/move`. */
  path: string;
  body: Record<string, unknown> | null;
}

/** Fichier touché, montré dans l'aperçu. */
export interface ProposalPreviewFile {
  path: string;
  operation: "create" | "modify" | "delete";
  additions: number;
  deletions: number;
}

/** Aperçu affiché avant « Confirmer » (facultatif) : il décrit ce qui part, il ne le change pas. */
export interface ProposalPreview {
  /** Diff unifié de ce qui partira (ex. Castor : la PR, le commit de correction). */
  diff?: string;
  /** Fichiers touchés. */
  files?: ProposalPreviewFile[];
  /** Texte montré tel quel, en Markdown (ex. un plan, la description d'une PR). */
  text?: string;
  /** Faits courts affichés à côté (dépôt, branche, commit…). */
  facts?: Record<string, string | number>;
}

export interface Proposal {
  version: typeof PROPOSAL_VERSION;
  id: string;
  agentId: string;
  /** Outil qui a produit la proposition (`propose_*`). */
  tool: string;
  /** Opération du catalogue (`card.create`, `card.move`…). */
  operation: string;
  /** Phrase affichée sur la carte de confirmation. */
  summary: string;
  call: ProposedCall;
  createdAt: string;
  expiresAt: string;
  /** Aperçu facultatif (diff, fichiers, texte, faits). */
  preview?: ProposalPreview;
  /** Avertissement facultatif affiché sur la carte de confirmation (« Vérifiez le diff d'abord. »). */
  warning?: string;
}

const PATH = /^\/api\/[A-Za-z0-9_\-/]+$/;

export const proposalPreviewSchema = z.strictObject({
  diff: z.string().max(MAX_PROPOSAL_PREVIEW_BYTES).optional(),
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(512),
        operation: z.enum(["create", "modify", "delete"]),
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
      }),
    )
    .max(500)
    .optional(),
  text: z.string().max(20_000).optional(),
  facts: z.record(z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/), z.union([z.string().max(300), z.number()])).optional(),
});

export const proposalSchema = z.strictObject({
  version: z.literal(PROPOSAL_VERSION),
  id: z.uuid(),
  agentId: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  tool: z.string().regex(/^propose_[a-z0-9_]+$/),
  operation: z.string().regex(/^[a-z]+(?:\.[a-z_]+)+$/),
  summary: z.string().min(1).max(500),
  call: z.strictObject({
    method: z.enum(["POST", "PUT", "PATCH"]),
    path: z
      .string()
      .max(300)
      .regex(PATH)
      .refine((p) => !p.includes(".."), "chemin invalide"),
    body: z.record(z.string(), z.unknown()).nullable(),
  }),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  preview: proposalPreviewSchema.optional(),
  warning: z.string().min(1).max(300).optional(),
});

/** Valide une proposition reçue (front, tests). Lève si elle sort du format. */
export function parseProposal(value: unknown): Proposal {
  const p = proposalSchema.parse(value) as Proposal;
  if (Buffer.byteLength(JSON.stringify(p.call.body ?? null), "utf8") > MAX_PROPOSAL_BODY_BYTES) {
    throw new Error("Corps de proposition trop gros.");
  }
  if (p.preview !== undefined && Buffer.byteLength(JSON.stringify(p.preview), "utf8") > MAX_PROPOSAL_PREVIEW_BYTES) {
    throw new Error("Aperçu de proposition trop gros.");
  }
  return p;
}

/** Opération d'écriture proposable : un modèle de chemin et un schéma de corps fermés. */
export interface ProposalOperation<P extends Record<string, string | number>, B extends z.ZodType> {
  readonly key: string;
  readonly method: ProposalMethod;
  /** Modèle de chemin avec paramètres `:nom`, ex. `/api/cards/:taskId/move`. */
  readonly path: string;
  readonly body: B;
  summary(params: P, body: z.output<B>, locale: string): string;
}

export function defineOperation<P extends Record<string, string | number>, B extends z.ZodType>(
  op: ProposalOperation<P, B>,
): ProposalOperation<P, B> {
  if (!/^[a-z]+(?:\.[a-z_]+)+$/.test(op.key)) throw new Error(`Clé d'opération invalide : ${op.key}`);
  if (!["POST", "PUT", "PATCH"].includes(op.method)) throw new Error(`Méthode interdite pour ${op.key} : ${op.method}`);
  if (!op.path.startsWith("/api/") || op.path.includes("..")) throw new Error(`Chemin invalide pour ${op.key}`);
  return Object.freeze(op);
}

export interface BuildProposalInput<P, B> {
  agentId: string;
  tool: string;
  params: P;
  body: B;
  locale?: string;
  now?: Date;
  ttlMs?: number;
  /** Aperçu facultatif affiché avant « Confirmer ». */
  preview?: ProposalPreview;
  /** Avertissement facultatif (300 caractères au plus). */
  warning?: string;
}

const PARAM = /^[A-Za-z0-9_-]{1,64}$/;

/** Construit la proposition : chemin rempli, corps validé. Rien n'est exécuté. */
export function buildProposal<P extends Record<string, string | number>, B extends z.ZodType>(
  op: ProposalOperation<P, B>,
  input: BuildProposalInput<P, unknown>,
): Proposal {
  const body = op.body.parse(input.body) as z.output<B>;
  const path = op.path.replace(/:([A-Za-z]+)/g, (_m, name: string) => {
    const value = input.params[name];
    if (value === undefined || !PARAM.test(String(value))) throw new Error(`Paramètre « ${name} » invalide pour ${op.key}.`);
    return encodeURIComponent(String(value));
  });
  const now = input.now ?? new Date();
  return parseProposal({
    version: PROPOSAL_VERSION,
    id: randomUUID(),
    agentId: input.agentId,
    tool: input.tool,
    operation: op.key,
    summary: op.summary(input.params, body, input.locale ?? "fr"),
    call: { method: op.method, path, body: (body ?? null) as Record<string, unknown> | null },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + (input.ttlMs ?? DEFAULT_PROPOSAL_TTL_MS)).toISOString(),
    ...(input.preview !== undefined ? { preview: input.preview } : {}),
    ...(input.warning !== undefined ? { warning: input.warning } : {}),
  });
}

/** Vrai si la proposition a expiré : le front ne l'exécute plus. */
export function isExpired(p: Proposal, now: Date = new Date()): boolean {
  return new Date(p.expiresAt).getTime() <= now.getTime();
}
