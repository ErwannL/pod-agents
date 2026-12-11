/**
 * Points d'entrée des déclencheurs de Tamis, branchés par la passerelle :
 * - `traiterEvenement` : `POST /agents/tamis/runs`, appelé par Orqea via `relais_outbox` ;
 * - `lotHoraire` : une fois par heure et par délégation (rattrapage, file, résumé).
 */
import type { CarteDeListe } from "../../../packages/tools/src/tamis/index.js";
import { lireCartesDeListe, verifierBoard } from "../../../packages/tools/src/tamis/index.js";
import { heureLocale, jourLocal, veille } from "./config.js";
import type { MotifIgnore } from "./declencheurs.js";
import { analyserEvenement, causeParTamis, cleIdempotence, filtrerEvenement } from "./declencheurs.js";
import { AGENT_ID, lirePolitique, type PolitiqueTamis } from "./delegation.js";
import type { ContexteTamis, IssueRun } from "./pipeline.js";
import { chargerEtat, suspendrePourQuota, trierCarte } from "./pipeline.js";
import { construireResume } from "./resume.js";
import type { AgentEvent, UserContext } from "./socle.js";

function ignore(motif: MotifIgnore): IssueRun {
  return { statut: "ignore", motif };
}

/** Déclencheur `event` : seule `card.created` dans la liste surveillée passe. */
export async function traiterEvenement(t: ContexteTamis, ctx: UserContext, brut: unknown): Promise<IssueRun> {
  const evenement = analyserEvenement(brut);
  if (!evenement.ok) return ignore("evenement_invalide");
  const politique = lirePolitique(ctx, t.config);
  if (!politique.ok) return { statut: "refuse", motif: "delegation_invalide" };
  const filtre = filtrerEvenement(evenement.data, politique.data);
  if (!filtre.ok) {
    t.logger.log({
      level: "debug",
      event: "tamis.ignore",
      agentId: AGENT_ID,
      userId: ctx.user.id,
      correlationId: ctx.correlationId,
      outcome: filtre.error,
      data: { cardId: evenement.data.cardId, revision: evenement.data.revision },
    });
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

  const board = await verifierBoard(t.orqea, ctx, politique.boardId);
  if (!board.ok) return { statut: "refuse", motif: board.error, ...vide };

  const resumeEnvoye = await envoyerResumeSiPrevu(t, ctx, politique);

  const quota = await t.quota.check(ctx);
  if (!quota.ok) {
    await suspendrePourQuota(t, ctx, politique);
    return { statut: "suspendu_quota", ...vide, resumeEnvoye, enAttente: await t.stockage.file.taille(politique.delegationId) };
  }
  await reprendreSiSuspendu(t, ctx, politique);

  let budget = t.config.lotTaille;
  let depuisFile = 0;
  let arret = false;
  for (const element of await t.stockage.file.lister(politique.delegationId, budget)) {
    const issue = await trierCarte(t, ctx, politique, element.evenement, { tentative: element.tentatives + 1 });
    budget -= 1;
    if (issue.statut === "en_attente") {
      if (issue.motif === "plafond" || issue.motif === "quota") {
        arret = true;
        break;
      }
      continue;
    }
    await t.stockage.file.retirer(element.cle);
    depuisFile += 1;
  }

  let rattrapees = 0;
  if (!arret && budget > 0) {
    const etat = await chargerEtat(t, politique);
    const curseur = etat.rattrapage;
    const depuis = curseur?.creeeLe ?? politique.creeeLe ?? etat.premiereVue;
    // Lecture plus large que le budget : les cartes déjà triées ou exclues ne coûtent rien.
    const cartes = await lireCartesDeListe(t.orqea, ctx, politique.listeId, depuis, Math.min(200, budget * 4));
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
      const issue = await trierCarte(t, ctx, politique, evenement, { tentative: 1 });
      budget -= 1;
      // La carte est triée, ignorée ou mise en file : le curseur peut la dépasser.
      dernier = position;
      if (issue.statut === "trie" || issue.statut === "a_votre_attention") rattrapees += 1;
      if (issue.statut === "en_attente" && (issue.motif === "plafond" || issue.motif === "quota")) break;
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
  carte: CarteDeListe,
): Promise<AgentEvent | undefined> {
  if (carte.boardId !== politique.boardId || carte.listId !== politique.listeId) return undefined;
  if (causeParTamis(carte.auteur)) return undefined;
  if (await t.stockage.idempotence.carteTriee(carte.id)) return undefined;
  if (await t.stockage.idempotence.estRevisionProduite(carte.id, carte.revision)) return undefined;
  if (await t.stockage.file.contient(cleIdempotence(carte.id, carte.revision))) return undefined;
  const evenement: AgentEvent = {
    type: "card.created",
    boardId: carte.boardId,
    listId: carte.listId,
    cardId: carte.id,
    revision: carte.revision,
    actor: carte.auteur ?? { type: "system" },
    source: carte.source,
  };
  return filtrerEvenement(evenement, politique).ok ? evenement : undefined;
}

async function reprendreSiSuspendu(t: ContexteTamis, ctx: UserContext, politique: PolitiqueTamis): Promise<void> {
  const etat = await chargerEtat(t, politique);
  if (!etat.suspendue) return;
  const { suspendue: _levee, ...reste } = etat;
  await t.stockage.delegations.enregistrer(reste);
  await t.notifier.notify(ctx, {
    kind: "alert",
    title: "Tri Tamis repris",
    body: "Le quota IA est de nouveau disponible : Tamis reprend le tri des cartes en attente.",
  });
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
