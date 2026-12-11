/**
 * Annulation d'un tri appliqué, pendant 7 jours. Comme toute écriture voulue par
 * l'utilisateur dans l'interface, l'annulation est une proposition : le front
 * exécute les appels inverses avec la session de l'utilisateur, puis le signale au
 * Pod. Un geste modifié depuis par un humain n'est pas défait.
 */
import type { EntreeJournal } from "../../../packages/tools/src/tamis/index.js";
import { appelsAnnulation, lireCarte, propositionAnnulation } from "../../../packages/tools/src/tamis/index.js";
import type { OrqeaClient, Proposal, Result, UserContext } from "./socle.js";
import { fail, ok } from "./socle.js";
import type { JournalTris } from "./stockage.js";

export type ErreurAnnulation = "not_found" | "deja_annule" | "delai_depasse" | "rien_a_annuler" | "unavailable";

export interface PlanAnnulation {
  readonly triId: string;
  readonly cardId: number;
  readonly annulableJusqua: string;
  readonly proposition: Proposal;
  /** Gestes que l'annulation laisse en place, modifiés depuis par un humain. */
  readonly gestesIgnores: number;
}

async function entreeAccessible(
  orqea: OrqeaClient,
  journal: JournalTris,
  ctx: UserContext,
  triId: string,
): Promise<Result<{ entree: EntreeJournal; carte: Awaited<ReturnType<typeof lireCarte>> }, "not_found">> {
  const entree = await journal.obtenir(triId);
  if (!entree) return fail("not_found");
  // L'utilisateur doit pouvoir lire la carte maintenant, avec son propre jeton.
  const carte = await lireCarte(orqea, ctx, entree.cardId);
  if (!carte.ok && carte.error !== "unavailable" && carte.error !== "timeout") return fail("not_found");
  if (carte.ok && carte.data.boardId !== entree.boardId) return fail("not_found");
  return ok({ entree, carte });
}

export async function preparerAnnulation(
  orqea: OrqeaClient,
  journal: JournalTris,
  ctx: UserContext,
  triId: string,
  maintenant: Date,
  nouvelId: (prefixe: string) => string,
): Promise<Result<PlanAnnulation, ErreurAnnulation>> {
  const acces = await entreeAccessible(orqea, journal, ctx, triId);
  if (!acces.ok) return acces;
  const { entree, carte } = acces.data;
  if (!carte.ok) return fail("unavailable");
  if (entree.gestes.length === 0 || !entree.annulableJusqua) return fail("rien_a_annuler");
  if (entree.annuleeLe) return fail("deja_annule");
  if (maintenant.getTime() > new Date(entree.annulableJusqua).getTime()) return fail("delai_depasse");
  const { calls, ignores } = appelsAnnulation(carte.data, entree.gestes);
  if (calls.length === 0) return fail("rien_a_annuler");
  return ok({
    triId,
    cardId: entree.cardId,
    annulableJusqua: entree.annulableJusqua,
    proposition: propositionAnnulation(nouvelId, calls),
    gestesIgnores: ignores.length,
  });
}

/** Le front a exécuté l'annulation : on la note au journal. */
export async function confirmerAnnulation(
  orqea: OrqeaClient,
  journal: JournalTris,
  ctx: UserContext,
  triId: string,
  maintenant: Date,
): Promise<Result<EntreeJournal, ErreurAnnulation>> {
  const acces = await entreeAccessible(orqea, journal, ctx, triId);
  if (!acces.ok) return acces;
  const { entree } = acces.data;
  if (entree.gestes.length === 0) return fail("rien_a_annuler");
  if (entree.annuleeLe) return fail("deja_annule");
  const annulee = await journal.marquerAnnulee(triId, ctx.user.id, maintenant);
  return annulee ? ok(annulee) : fail("not_found");
}
