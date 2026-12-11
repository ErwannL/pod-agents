/**
 * Résolution des références d'une étape (cartes et listes créées plus tôt dans l'exécution).
 * À l'usage du front : il range l'id de chaque objet créé sous la `ref` de son étape, puis
 * résout l'étape suivante avant de l'envoyer avec le jeton de l'utilisateur.
 *
 * Aucune requête n'est envoyée ici : le Pod n'exécute jamais un plan.
 */
import type { BulkOperation, CompiledStep, IdOrRef } from "./types.ts";

export interface ResolvedRequest {
  readonly method: "POST" | "PUT";
  readonly path: string;
  readonly body: unknown;
}

export class UnresolvedRefError extends Error {
  readonly ref: string;
  constructor(ref: string) {
    super(`Référence non résolue : ${ref}`);
    this.ref = ref;
    this.name = "UnresolvedRefError";
  }
}

export type RefMap = Readonly<Record<string, number>>;

/**
 * Remplace chaque `{ ref }` par l'id créé. Sans `skipUnresolved`, une référence inconnue lève
 * une erreur (l'aller ne doit jamais en rencontrer). Avec, les cartes non créées sont retirées
 * de l'appel (annulation après un aller partiel) et l'étape devient `null` si plus rien n'y reste.
 *
 * Une création de liste dont la référence est déjà résolue est sautée (`null`) : l'annulation
 * réutilise la liste d'archives créée par l'aller au lieu d'en créer une seconde.
 */
export function resolveStep(step: CompiledStep, refs: RefMap, opts: { skipUnresolved?: boolean } = {}): ResolvedRequest | null {
  if (step.kind === "create_list" && refs[step.ref] !== undefined) return null;
  const lookup = (t: IdOrRef): number | null => {
    if (typeof t === "number") return t;
    const v = refs[t.ref];
    if (v !== undefined) return v;
    if (opts.skipUnresolved) return null;
    throw new UnresolvedRefError(t.ref);
  };
  if (step.kind !== "bulk") return { method: step.request.method, path: step.request.path, body: step.request.body };

  const cardIds = step.request.body.card_ids.map(lookup).filter((n): n is number => n !== null);
  if (cardIds.length === 0) return null;
  const operations: BulkOperation[] = [];
  for (const op of step.request.body.operations) {
    if (op.type === "move") {
      const list = lookup(op.list_id);
      if (list === null) return null;
      operations.push({ type: "move", list_id: list, placement: op.placement });
    } else {
      operations.push(op);
    }
  }
  return { method: "POST", path: step.request.path, body: { card_ids: cardIds, operations } };
}

/** Id renvoyé par Orqea à la création d'une carte ou d'une liste (`{ card }`, `{ list }` ou objet nu). */
export function createdIdFrom(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  for (const v of [b.card, b.list, b]) {
    if (typeof v === "object" && v !== null) {
      const id = (v as Record<string, unknown>).id;
      if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) return id;
    }
  }
  return null;
}
