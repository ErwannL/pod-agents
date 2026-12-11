/**
 * Annulation d'un tri appliqué, pendant 7 jours. Comme toute écriture voulue par
 * l'utilisateur dans l'interface, l'annulation est une proposition du socle
 * (`@pod/proposals`) : le front l'exécute avec la session de l'utilisateur
 * (`POST /api/cards/bulk`, une seule transaction), puis le signale au Pod. Un geste
 * modifié depuis par un humain n'est pas défait.
 */
import type { OrqeaClient, UserContext } from "@pod/core";
import type { Proposal } from "@pod/proposals";
import { tamis } from "@pod/tools";
import type { JournalTris } from "./stockage.ts";

type Result<T, E extends string> = tamis.Result<T, E>;

export type ErreurAnnulation = "not_found" | "deja_annule" | "delai_depasse" | "rien_a_annuler" | "unavailable";

export interface PlanAnnulation {
  readonly triId: string;
  readonly cardId: number;
  readonly annulableJusqua: string;
  /** Proposition du socle : un seul appel, exécuté par le front après le clic. */
  readonly proposition: Proposal;
  /** Gestes que l'annulation laisse en place, modifiés depuis par un humain. */
  readonly gestesIgnores: number;
}

type LectureCarte = Awaited<ReturnType<typeof tamis.lireCarte>>;

async function entreeAccessible(
  orqea: OrqeaClient,
  journal: JournalTris,
  ctx: UserContext,
  triId: string,
): Promise<Result<{ entree: tamis.EntreeJournal; carte: LectureCarte }, "not_found">> {
  const entree = await journal.obtenir(triId);
  if (!entree) return tamis.fail("not_found");
  // L'utilisateur doit pouvoir lire la carte maintenant, avec son propre jeton.
  const carte = await tamis.lireCarte(orqea.reader(ctx), entree.cardId);
  if (!carte.ok && carte.error !== "unavailable" && carte.error !== "reponse_invalide") return tamis.fail("not_found");
  if (carte.ok && carte.data.boardId !== entree.boardId) return tamis.fail("not_found");
  return tamis.ok({ entree, carte });
}

export async function preparerAnnulation(
  orqea: OrqeaClient,
  journal: JournalTris,
  ctx: UserContext,
  triId: string,
  maintenant: Date,
): Promise<Result<PlanAnnulation, ErreurAnnulation>> {
  const acces = await entreeAccessible(orqea, journal, ctx, triId);
  if (!acces.ok) return acces;
  const { entree, carte } = acces.data;
  if (!carte.ok) return tamis.fail("unavailable");
  if (entree.gestes.length === 0 || !entree.annulableJusqua) return tamis.fail("rien_a_annuler");
  if (entree.annuleeLe) return tamis.fail("deja_annule");
  const jusqua = new Date(entree.annulableJusqua);
  if (maintenant.getTime() > jusqua.getTime()) return tamis.fail("delai_depasse");
  const { operations, ignores } = tamis.appelsAnnulation(carte.data, entree.gestes);
  if (operations.length === 0) return tamis.fail("rien_a_annuler");
  return tamis.ok({
    triId,
    cardId: entree.cardId,
    annulableJusqua: entree.annulableJusqua,
    proposition: tamis.propositionAnnulation(entree.cardId, operations, maintenant, jusqua),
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
): Promise<Result<tamis.EntreeJournal, ErreurAnnulation>> {
  const acces = await entreeAccessible(orqea, journal, ctx, triId);
  if (!acces.ok) return acces;
  const { entree } = acces.data;
  if (entree.gestes.length === 0) return tamis.fail("rien_a_annuler");
  if (entree.annuleeLe) return tamis.fail("deja_annule");
  const annulee = await journal.marquerAnnulee(triId, ctx.user.id, maintenant);
  return annulee ? tamis.ok(annulee) : tamis.fail("not_found");
}
