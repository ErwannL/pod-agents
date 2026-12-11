/**
 * Lecture de la délégation (SEC-14) telle que Tamis l'applique : board et liste
 * surveillés, gestes délégués, période d'essai, options.
 */
import type { Geste } from "../../../packages/tools/src/tamis/index.js";
import { estGeste } from "../../../packages/tools/src/tamis/index.js";
import type { ConfigTamis } from "./config.js";
import { ajouterJours } from "./config.js";
import type { Result, UserContext } from "./socle.js";
import { fail, ok } from "./socle.js";
import type { EtatDelegation } from "./stockage.js";

export const AGENT_ID = "tamis";

/** Outils sans lesquels Tamis ne peut rien trier : lectures du pipeline et suggestion (V1). */
export const OUTILS_REQUIS: readonly string[] = [
  "get_task",
  "list_lists",
  "list_labels",
  "list_priorities",
  "search_tasks",
  "propose_triage",
];

/** Clés des réglages de Tamis dans `delegation.options`. */
export const OPTIONS = {
  trierManuelles: "tamis.trier_manuelles",
  passerEssai: "tamis.passer_essai",
  resumeQuotidien: "tamis.resume_quotidien",
  fuseau: "tamis.fuseau",
} as const;

export interface PolitiqueTamis {
  readonly delegationId: string;
  readonly proprietaireId: number;
  /** Board de la liste surveillée : `boardIds[0]` de la délégation. */
  readonly boardId: number;
  readonly listeId: number;
  /** Boards vers lesquels un changement de board peut être proposé (V3). */
  readonly boardsRoutage: readonly number[];
  /** Gestes cochés par l'utilisateur, limités à ceux que Tamis sait faire. */
  readonly gestes: readonly Geste[];
  readonly outils: ReadonlySet<string>;
  /** L'utilisateur a demandé le tri automatique (V2). */
  readonly v2Demandee: boolean;
  readonly fusion: boolean;
  readonly routage: boolean;
  /** Trier aussi les cartes créées à la main (désactivé par défaut). */
  readonly trierManuelles: boolean;
  /** Passer la période d'essai (dry run) de 7 jours. */
  readonly passerEssai: boolean;
  /** Notification quotidienne du résumé (activée par défaut, facultative). */
  readonly resumeQuotidien: boolean;
  readonly fuseau: string;
  readonly creeeLe?: string;
}

function booleen(valeur: string | number | boolean | undefined, parDefaut: boolean): boolean {
  if (valeur === undefined) return parDefaut;
  return valeur === true || valeur === "true" || valeur === 1 || valeur === "1";
}

function fuseauValide(valeur: unknown, parDefaut: string): string {
  if (typeof valeur !== "string") return parDefaut;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: valeur });
    return valeur;
  } catch {
    return parDefaut;
  }
}

export function lirePolitique(
  ctx: UserContext,
  config: Pick<ConfigTamis, "fuseauParDefaut">,
): Result<PolitiqueTamis, "delegation_invalide"> {
  const d = ctx.delegation;
  if (!d) return fail("delegation_invalide", "Tamis n'agit que sous délégation.");
  if (d.agentId !== AGENT_ID) return fail("delegation_invalide", "Délégation d'un autre agent.");
  const boardId = d.boardIds[0];
  if (boardId === undefined || d.listId === undefined) {
    return fail("delegation_invalide", "La délégation doit viser un board et une liste.");
  }
  const outils = new Set(d.tools);
  if (OUTILS_REQUIS.some((nom) => !outils.has(nom))) {
    return fail("delegation_invalide", "La délégation doit autoriser la lecture de la carte et propose_triage.");
  }
  const gestes = d.allowedWrites.filter(estGeste);
  const options = d.options ?? {};
  return ok({
    delegationId: d.id,
    proprietaireId: ctx.user.id,
    boardId,
    listeId: d.listId,
    boardsRoutage: d.boardIds.slice(1).filter((id) => id !== boardId),
    gestes,
    outils,
    v2Demandee: gestes.length > 0 && outils.has("apply_triage"),
    fusion: outils.has("propose_merge"),
    routage: outils.has("propose_move_board"),
    trierManuelles: booleen(options[OPTIONS.trierManuelles], false),
    passerEssai: booleen(options[OPTIONS.passerEssai], false),
    resumeQuotidien: booleen(options[OPTIONS.resumeQuotidien], true),
    fuseau: fuseauValide(options[OPTIONS.fuseau], config.fuseauParDefaut),
    ...(d.createdAt ? { creeeLe: d.createdAt } : {}),
  });
}

export interface EtatEssai {
  readonly actif: boolean;
  /** Fin de la période d'essai ; `null` si elle n'a pas commencé ou ne s'applique pas. */
  readonly jusqua: Date | null;
}

/**
 * Période d'essai (question ouverte du cahier, tranchée : activée par défaut).
 * Elle commence la première fois que Tamis voit la délégation avec des gestes
 * délégués, dure 7 jours, et l'utilisateur peut la passer.
 */
export function etatEssai(
  politique: PolitiqueTamis,
  etat: EtatDelegation | undefined,
  maintenant: Date,
  config: Pick<ConfigTamis, "essaiJours">,
): EtatEssai {
  if (!politique.v2Demandee || politique.passerEssai) return { actif: false, jusqua: null };
  const debut = etat?.v2DepuisLe ? new Date(etat.v2DepuisLe) : maintenant;
  const jusqua = ajouterJours(debut, config.essaiJours);
  return { actif: maintenant < jusqua, jusqua };
}

/** Met à jour l'état mémorisé d'une délégation (première vue, début de V2). */
export function etatAJour(
  politique: PolitiqueTamis,
  etat: EtatDelegation | undefined,
  maintenant: Date,
): EtatDelegation {
  const iso = maintenant.toISOString();
  const base: EtatDelegation = etat ?? {
    delegationId: politique.delegationId,
    proprietaireId: politique.proprietaireId,
    listeId: politique.listeId,
    premiereVue: iso,
  };
  if (politique.v2Demandee && !base.v2DepuisLe) return { ...base, v2DepuisLe: iso };
  if (!politique.v2Demandee && base.v2DepuisLe) {
    // V2 décochée : une réactivation repartira pour une nouvelle période d'essai.
    const { v2DepuisLe: _retire, ...reste } = base;
    return reste;
  }
  return base;
}
