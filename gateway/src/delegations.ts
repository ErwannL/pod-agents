// Délégations (SEC-14) vues par la passerelle : Orqea les frappe et les révoque, jamais le Pod.
//
// Pour une exécution différée, l'exécuteur obtient d'Orqea la délégation et un jeton `pod` lié à elle
// (route de service `redeemDelegation`, à créer dans Orqea), avec le secret du Pod auprès d'Orqea
// (`ORQEA_POD_SERVICE_SECRET`). L'identité vient ensuite du jeton (`GET /api/user/me`), jamais de la
// réponse ni de la requête d'Orqea (SEC-01). Quand un agent ne doit plus être déclenché (délégation
// révoquée, accès au board perdu), l'exécuteur le signale à Orqea (`stopDelegation`).

import { z } from "zod";
import { OrqeaError, type Delegation, type OrqeaClient } from "@pod/core";

export type DelegationRedeem =
  | {
      readonly status: "active";
      readonly token: string;
      readonly delegation: Delegation;
      /** Auteur de la délégation selon Orqea, s'il le donne : comparé à l'identité du jeton (défense). */
      readonly userId?: string;
    }
  | { readonly status: "missing" | "revoked" | "expired" };

export interface DelegationSource {
  /** Délégation et jeton délégué. Lève `OrqeaError` si Orqea ne répond pas ou refuse le secret du Pod. */
  redeem(delegationId: string, agentId: string, correlationId: string): Promise<DelegationRedeem>;
  /** Signale à Orqea que l'agent ne doit plus être déclenché pour cette délégation (raison codée). */
  stop(delegationId: string, agentId: string, reason: string, correlationId: string): Promise<void>;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const id = z.union([z.string(), z.number().int().nonnegative()]).transform(String).pipe(z.string().regex(ID));
const toolName = z.string().regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/);
/**
 * Écriture autorisée sans confirmation : un nom d'outil, ou un geste d'un outil (`apply_triage:label`)
 * quand l'outil distingue plusieurs écritures. Le registre ne compare que le nom exact de l'outil ;
 * l'outil lit lui-même ses gestes.
 */
const writeName = z.string().regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?::[a-z][a-z0-9_]{0,31})?$/);
const isoInstant = z
  .string()
  .max(40)
  .refine((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)), { message: "date ISO 8601 attendue" })
  .transform((s) => new Date(s).toISOString());

/** Réponse de `redeemDelegation` : champs inconnus ignorés, chaque champ connu validé. */
const grantSchema = z.object({
  token: z.string().min(8).max(4096).regex(/^[A-Za-z0-9._~+/=-]+$/),
  delegation: z.object({
    id,
    userId: id.optional(),
    agentId: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    boardIds: z.array(id).min(1).max(50),
    listId: id.nullish(),
    tools: z.array(toolName).max(64),
    writesWithoutConfirmation: z.array(writeName).max(32).default([]),
    createdAt: isoInstant.nullish(),
    options: z
      .record(z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), z.union([z.string().max(200), z.number().finite(), z.boolean()]))
      .refine((o) => Object.keys(o).length <= 32, { message: "32 réglages au plus" })
      .optional(),
  }),
});

/** Lit la réponse d'Orqea ; `null` si elle est hors contrat. */
export function parseDelegationGrant(body: unknown): { token: string; delegation: Delegation; userId?: string } | null {
  const parsed = grantSchema.safeParse(body);
  if (!parsed.success) return null;
  const d = parsed.data.delegation;
  const delegation: Delegation = {
    id: d.id,
    agentId: d.agentId,
    boardIds: [...new Set(d.boardIds)],
    ...(d.listId !== undefined && d.listId !== null ? { listId: d.listId } : {}),
    tools: [...new Set(d.tools)],
    writesWithoutConfirmation: [...new Set(d.writesWithoutConfirmation)],
    ...(d.createdAt !== undefined && d.createdAt !== null ? { createdAt: d.createdAt } : {}),
    ...(d.options ? { options: { ...d.options } } : {}),
  };
  return { token: parsed.data.token, delegation, ...(d.userId !== undefined ? { userId: d.userId } : {}) };
}

/** Délégations lues dans Orqea (routes de service `redeemDelegation` et `stopDelegation`). */
export class OrqeaDelegationSource implements DelegationSource {
  private readonly orqea: OrqeaClient;
  private readonly secret: string;

  constructor(orqea: OrqeaClient, secret: string) {
    this.orqea = orqea;
    this.secret = secret;
  }

  async redeem(delegationId: string, agentId: string, correlationId: string): Promise<DelegationRedeem> {
    let body: unknown;
    try {
      body = await this.orqea.serviceRequest(this.secret, correlationId, "redeemDelegation", { delegationId }, { body: { agentId } });
    } catch (err) {
      if (err instanceof OrqeaError && err.code === "not_found") return { status: "missing" };
      if (err instanceof OrqeaError && err.status === 410) {
        return { status: err.orqeaCode === "DELEGATION_EXPIRED" ? "expired" : "revoked" };
      }
      throw err;
    }
    const grant = parseDelegationGrant(body);
    if (!grant) throw new OrqeaError("bad_response", 200, "DELEGATION_INVALID");
    return { status: "active", ...grant };
  }

  async stop(delegationId: string, agentId: string, reason: string, correlationId: string): Promise<void> {
    await this.orqea.serviceRequest(this.secret, correlationId, "stopDelegation", { delegationId }, { body: { agentId, reason } });
  }
}
