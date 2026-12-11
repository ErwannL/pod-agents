/**
 * Points d'entrée des déclencheurs de Tamis, appelés par `runDeferred` (`differe.ts`) sous
 * l'exécuteur différé de la passerelle (`POST /agents/tamis/runs`) :
 * - `traiterEvenement` : `trigger: "event"`, envoyé par Orqea via `relais_outbox` à la
 *   création d'une carte (événement `DeferredEvent` du socle) ;
 * - `lotHoraire` : `trigger: "schedule"`, une fois par heure et par délégation active
 *   (file d'attente, rattrapage, résumé).
 */
import type { UserContext } from "@pod/core";
import { tamis } from "@pod/tools";
import { heureLocale, jourLocal, veille } from "./config.ts";
import type { MotifIgnore } from "./declencheurs.ts";
import { causeParTamis, cleIdempotence, filtrerEvenement } from "./declencheurs.ts";
import { lirePolitique, type PolitiqueTamis } from "./delegation.ts";
import type { ContexteTamis, IssueRun } from "./pipeline.ts";
import { chargerEtat, journaliser, suspendrePourQuota, trierCarte } from "./pipeline.ts";
import { construireResume } from "./resume.ts";
import { versEvenementCarte, type EvenementCarte } from "./socle.ts";

function ignore(motif: MotifIgnore): IssueRun {
  return { statut: "ignore", motif };
}

/** Déclencheur `event` : seule `card.created` dans la liste surveillée passe. */
export async function traiterEvenement(t: ContexteTamis, ctx: UserContext, brut: unknown): Promise<IssueRun> {
  const evenement = versEvenementCarte(brut);
  if (!evenement.ok) return ignore("evenement_invalide");
  const politique = lirePolitique(ctx, t.config);
  if (!politique.ok) return { statut: "refuse", motif: "delegation_invalide" };
  const filtre = filtrerEvenement(evenement.data, politique.data);
  if (!filtre.ok) {
    journaliser(t, ctx, "tamis.ignore", { outcome: "ignore", reason: filtre.error, source: evenement.data.source }, "debug");
    return ignore(filtre.error);
  }
  // Une révision produite par Tamis ne le redéclenche jamais, quel que soit l'événement.
  if (await t.stockage.idempotence.estRevisionProduite(evenement.data.cardId, evenement.data.revision)) {
    return ignore("revision_tamis");
  }
  return trierCarte(t, ctx, politique.data, evenement.data, { tentative: 1 });
}

export interface BilanLot {
  readonly statut: "termine" | "refuse" | "suspendu_quota";
  readonly motif?: string;
  readonly depuisFile: number;
  readonly rattrapees: number;
  readonly enAttente: number;
  readonly resumeEnvoye: boolean;
  /**
   * Lot coupé avant la fin : `budget` (temps ou jetons de l'exécution), `arret` (arrêt
   * imposé par le socle), `plafond` ou `quota`. Le reste attend le lot suivant.
   */
  readonly coupe?: "budget" | "arret" | "plafond" | "quota";
}

/**
 * Lot horaire d'une délégation : reprend la file d'attente (plafond, quota,
 * indisponibilité), rattrape les cartes jamais reçues (panne), envoie le résumé
 * quotidien. Borné à `lotTaille` cartes.
 */
export async function lotHoraire(t: ContexteTamis, ctx: UserContext): Promise<BilanLot> {
  const vide = { depuisFile: 0, rattrapees: 0, enAttente: 0, resumeEnvoye: false };
  const lu = lirePolitique(ctx, t.config);
  if (!lu.ok) return { statut: "refuse", motif: "delegation_invalide", ...vide };
  const politique = lu.data;

  const board = await tamis.verifierBoard(t.lecteur(ctx), politique.boardId);
  if (!board.ok) return { statut: "refuse", motif: board.error, ...vide };

  const resumeEnvoye = await envoyerResumeSiPrevu(t, ctx, politique);

  const quota = await t.quota.check(ctx);
  if (!quota.ok) {
    await suspendrePourQuota(t, ctx, politique);
    return { statut: "suspendu_quota", ...vide, resumeEnvoye, enAttente: await t.stockage.file.taille(politique.delegationId) };
  }
  // La suspension pour quota est levée (et signalée) par la première carte que le modèle trie.

  let budget = t.config.lotTaille;
  let depuisFile = 0;
  let coupe: BilanLot["coupe"];
  /** Avant chaque carte : arrêt imposé par le socle, ou budget de l'exécution épuisé. */
  const couper = (): boolean => {
    if (t.arret?.()) coupe = "arret";
    else if (t.budget && !t.budget.peutContinuer()) coupe = "budget";
    return coupe !== undefined;
  };
  /** Après chaque carte : plafond journalier ou quota atteints, inutile d'aller plus loin. */
  const bloquee = (issue: IssueRun): boolean => {
    if (issue.statut === "en_attente" && (issue.motif === "plafond" || issue.motif === "quota")) coupe = issue.motif;
    return coupe !== undefined;
  };

  for (const element of await t.stockage.file.lister(politique.delegationId, budget)) {
    if (couper()) break;
    const issue = await trierCarte(t, ctx, politique, element.evenement, { tentative: element.tentatives + 1 });
    budget -= 1;
    if (bloquee(issue)) break;
    if (issue.statut === "en_attente") continue;
    await t.stockage.file.retirer(element.cle);
    depuisFile += 1;
  }

  let rattrapees = 0;
  if (coupe === undefined && budget > 0) {
    const etat = await chargerEtat(t, politique);
    const curseur = etat.rattrapage;
    const depuis = curseur?.creeeLe ?? politique.creeeLe ?? etat.premiereVue;
    // Lecture plus large que le budget : les cartes déjà triées ou exclues ne coûtent rien.
    const cartes = await tamis.lireCartesDeListe(t.lecteur(ctx), politique.listeId, depuis, Math.min(200, budget * 4));
    let dernier = curseur;
    for (const carte of [...(cartes.ok ? cartes.data : [])].sort(comparerPosition)) {
      if (curseur && comparerPosition(carte, curseur) <= 0) continue;
      if (budget <= 0) break;
      const position = { creeeLe: carte.creeeLe, id: carte.id };
      const evenement = await evenementManque(t, politique, carte);
      if (!evenement) {
        dernier = position;
        continue;
      }
      if (couper()) break;
      const issue = await trierCarte(t, ctx, politique, evenement, { tentative: 1 });
      budget -= 1;
      // La carte est triée, ignorée ou mise en file : le curseur peut la dépasser.
      dernier = position;
      if (issue.statut === "trie" || issue.statut === "a_votre_attention") rattrapees += 1;
      if (bloquee(issue)) break;
    }
    if (dernier && dernier !== curseur) {
      const aJour = await chargerEtat(t, politique);
      await t.stockage.delegations.enregistrer({ ...aJour, rattrapage: dernier });
    }
  }

  return {
    statut: "termine",
    depuisFile,
    rattrapees,
    enAttente: await t.stockage.file.taille(politique.delegationId),
    resumeEnvoye,
    ...(coupe ? { coupe } : {}),
  };
}

/** Ordre de la liste d'Orqea : date de création, puis id. */
function comparerPosition(a: { creeeLe: string; id: number }, b: { creeeLe: string; id: number }): number {
  return a.creeeLe < b.creeeLe ? -1 : a.creeeLe > b.creeeLe ? 1 : a.id - b.id;
}

/**
 * Événement `card.created` reconstitué pour une carte manquée (jamais triée, ni en
 * file, ni produite par Tamis, et triable selon la délégation), sinon `undefined`.
 */
async function evenementManque(
  t: ContexteTamis,
  politique: PolitiqueTamis,
  carte: tamis.CarteDeListe,
): Promise<EvenementCarte | undefined> {
  if (carte.boardId !== politique.boardId || carte.listId !== politique.listeId) return undefined;
  if (causeParTamis(carte.auteur)) return undefined;
  if (await t.stockage.idempotence.carteTriee(carte.id)) return undefined;
  if (await t.stockage.idempotence.estRevisionProduite(carte.id, carte.revision)) return undefined;
  if (await t.stockage.file.contient(cleIdempotence(carte.id, carte.revision))) return undefined;
  const evenement: EvenementCarte = {
    type: "card.created",
    boardId: carte.boardId,
    listId: carte.listId,
    cardId: carte.id,
    revision: carte.revision,
    source: carte.source,
    actor: carte.auteur?.userId ?? carte.auteur?.agentId ?? null,
  };
  return filtrerEvenement(evenement, politique).ok ? evenement : undefined;
}

/** Le premier lot après l'heure du résumé envoie celui de la veille, une fois par jour. */
async function envoyerResumeSiPrevu(t: ContexteTamis, ctx: UserContext, politique: PolitiqueTamis): Promise<boolean> {
  if (!politique.resumeQuotidien) return false;
  const maintenant = t.clock.now();
  if (heureLocale(maintenant, politique.fuseau) < t.config.heureResume) return false;
  const aujourdhui = jourLocal(maintenant, politique.fuseau);
  const etat = await chargerEtat(t, politique);
  if (etat.dernierResume === aujourdhui) return false;
  await t.stockage.delegations.enregistrer({ ...etat, dernierResume: aujourdhui });
  // Le résumé ne compte que les tris faits sous cette délégation (une liste peut en avoir plusieurs).
  const resume = construireResume(
    (await t.stockage.journal.parListe(politique.listeId)).filter((e) => e.delegationId === politique.delegationId),
    (await t.stockage.suggestions.parListe(politique.listeId)).filter((s) => s.delegationId === politique.delegationId),
    veille(maintenant, politique.fuseau),
    politique.fuseau,
  );
  if (resume.triees + resume.aVotreAttention + resume.doublonsFusionnes === 0) return false;
  await t.notifier.notify(ctx, { kind: "summary", title: "Tri de Tamis d'hier", body: `${resume.texte}.` });
  return true;
}
