/**
 * Lecture de la délégation (SEC-14) telle que Tamis l'applique : board et liste
 * surveillés, gestes délégués, période d'essai, options.
 *
 * Délégation du socle (`ctx.delegation`) :
 * - `boardIds[0]` : board de la liste surveillée ; les suivants : boards de routage (V3) ;
 * - `listId` : liste surveillée ;
 * - `tools` : outils couverts ; `propose_triage` au moins ;
 * - `writesWithoutConfirmation` : `apply_triage` pour la V2 (le registre l'exige) ;
 * - `options` (réglages de la liste) : gestes cochés (`tamis.gestes` : `label`, `priority`,
 *   `move_same_board`), options de tri, fuseau, et date de création (`tamis.cree_le`,
 *   faute de `Delegation.createdAt` dans le socle : voir `socle.ts`).
 */
import { tamis } from "@pod/tools";
import type { UserContext } from "@pod/core";
import type { ConfigTamis } from "./config.ts";
import { ajouterJours } from "./config.ts";
import { extrasDelegation, OPTION_CREE_LE, type ValeurOption } from "./socle.ts";
import type { EtatDelegation } from "./stockage.ts";

type Geste = tamis.Geste;
type Result<T, E extends string = string> = tamis.Result<T, E>;

export const AGENT_ID = "tamis";

/** Outil sans lequel Tamis ne peut rien trier : la suggestion (V1). Les lectures sont faites par le code. */
export const OUTILS_REQUIS: readonly string[] = ["propose_triage"];

/** Clés des réglages de Tamis dans les options de la délégation. */
export const OPTIONS = {
  gestes: tamis.OPTION_GESTES,
  creeLe: OPTION_CREE_LE,
  trierManuelles: "tamis.trier_manuelles",
  passerEssai: "tamis.passer_essai",
  resumeQuotidien: "tamis.resume_quotidien",
  fuseau: "tamis.fuseau",
} as const;

export interface PolitiqueTamis {
  readonly delegationId: string;
  /** Propriétaire de la délégation (id Orqea, en texte comme dans le socle). */
  readonly proprietaireId: string;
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

function booleen(valeur: ValeurOption | undefined, parDefaut: boolean): boolean {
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
  if (!d) return tamis.fail("delegation_invalide", "Tamis n'agit que sous délégation.");
  if (d.agentId !== AGENT_ID || ctx.agentId !== AGENT_ID) return tamis.fail("delegation_invalide", "Délégation d'un autre agent.");
  const boardId = tamis.entier(d.boardIds[0]);
  const listeId = tamis.entier(d.listId);
  if (!boardId || !listeId) {
    return tamis.fail("delegation_invalide", "La délégation doit viser un board et une liste.");
  }
  const outils = new Set(d.tools);
  if (OUTILS_REQUIS.some((nom) => !outils.has(nom))) {
    return tamis.fail("delegation_invalide", "La délégation doit autoriser propose_triage.");
  }
  const gestes = tamis.gestesDeLaDelegation(d);
  const { createdAt, options } = extrasDelegation(d);
  return tamis.ok({
    delegationId: d.id,
    proprietaireId: ctx.user.id,
    boardId,
    listeId,
    boardsRoutage: d.boardIds
      .slice(1)
      .map((id) => tamis.entier(id))
      .filter((id): id is number => id !== undefined && id > 0 && id !== boardId),
    gestes,
    outils,
    v2Demandee: gestes.length > 0 && outils.has("apply_triage"),
    fusion: outils.has("propose_merge"),
    routage: outils.has("propose_move_board"),
    trierManuelles: booleen(options[OPTIONS.trierManuelles], false),
    passerEssai: booleen(options[OPTIONS.passerEssai], false),
    resumeQuotidien: booleen(options[OPTIONS.resumeQuotidien], true),
    fuseau: fuseauValide(options[OPTIONS.fuseau], config.fuseauParDefaut),
    ...(createdAt ? { creeeLe: createdAt } : {}),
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
