/**
 * Pipeline de tri d'une carte. Le code, pas le modèle, charge la carte, le
 * vocabulaire du board et les candidats doublons ; le modèle n'a ensuite qu'un
 * outil final à appeler. Idempotence (carte + révision), plafond journalier, quota
 * du propriétaire de la délégation et board chiffré sont tranchés ici, avant tout
 * appel au modèle.
 *
 * Le pipeline ne voit le socle qu'à travers les services d'une exécution
 * (`ServicesExecution`) : lecteur GET d'Orqea, outils du registre, modèle, et, sous
 * l'exécuteur différé, le motif d'arrêt imposé par le socle et le budget de l'exécution.
 * Deux branchements les fournissent :
 * - `branchementDiffere` (`differe.ts`) : les services de `DeferredRunInput` (lecteur
 *   délégué, outils du déclencheur, modèle compté, magasin de clés), en production ;
 * - `completerDependances` : le client Orqea, le registre et le résolveur de modèle du
 *   socle, pour les routes de l'interface, les tests et l'eval.
 * Journaux par le logger du socle (`Logger`, champs de la liste blanche seulement).
 */
import {
  createLinkPolicy,
  type AgentToolset,
  type Effort,
  type LinkPolicy,
  type LogFields,
  type Logger,
  type ModelProvider,
  type OrqeaClient,
  type OrqeaReader,
  type ResolvedModel,
  type UserContext,
} from "@pod/core";
import { createDefaultRegistry, tamis, type ToolRegistry } from "@pod/tools";
import type { FinBoucle } from "./boucle.ts";
import { executerBoucle } from "./boucle.ts";
import type { ConfigTamis } from "./config.ts";
import { CONFIG_TAMIS, jourLocal } from "./config.ts";
import type { MotifIgnore } from "./declencheurs.ts";
import { cleIdempotence } from "./declencheurs.ts";
import { AGENT_ID, etatAJour, etatEssai, type PolitiqueTamis } from "./delegation.ts";
import { construirePremierMessage } from "./message.ts";
import type { AiQuota, Clock, EvenementCarte, Notifier, UsageModele } from "./socle.ts";
import type { EtatDelegation, MotifAttente, StockageTamis } from "./stockage.ts";

/** Modèle d'une exécution : celui que le socle a résolu (et, en différé, compté). */
export interface ModeleExecution {
  readonly provider: ModelProvider;
  readonly model: string;
  readonly effort?: Effort;
  /** Source du modèle (`orqea_key`, `user_key`, `orqea_auto`), si le socle la donne. */
  readonly source?: string;
}

/**
 * Budget d'une exécution qui trie plusieurs cartes (lot horaire) : temps et jetons de
 * l'exécution différée (SEC-16). Le lot s'arrête avant une carte qui ne tiendrait plus
 * dedans ; les suivantes attendent le lot suivant (file et curseur gardés).
 */
export interface BudgetLot {
  /** Vrai s'il reste de quoi trier une carte de plus. */
  peutContinuer(): boolean;
  /** Jetons consommés par une carte. */
  noter(usage: UsageModele): void;
}

/** Services du socle pour une exécution de Tamis. */
export interface ServicesExecution {
  /** Lecteur GET d'Orqea (routes `tool: true`), lié au jeton du contexte. */
  readonly lecteur: (ctx: UserContext) => OrqeaReader;
  /** Outils nommés, exécutés par le registre du socle (droits, délégation, objet strict, journal). */
  readonly outils: (ctx: UserContext, noms: readonly tamis.NomOutilTamis[]) => AgentToolset;
  /** Modèle de l'utilisateur ; lève s'il n'y en a pas. */
  readonly resolveModel: (ctx: UserContext) => Promise<ModeleExecution>;
  /**
   * Arrêt imposé par le socle à l'exécution (quota refusé au premier tour, plafond de
   * temps ou de jetons, arrêt de la passerelle) : son motif, sinon `null`.
   */
  readonly arret?: () => string | null;
  readonly budget?: BudgetLot;
}

/** Tout ce dont le pipeline a besoin, valeurs par défaut comprises. */
export interface ContexteTamis extends ServicesExecution {
  readonly quota: AiQuota;
  readonly notifier: Notifier;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly stockage: StockageTamis;
  readonly systemPrompt: string;
  readonly config: ConfigTamis;
  readonly nouvelId: (prefixe: string) => string;
}

/** Dépendances de Tamis branché directement sur le client Orqea du socle (routes, tests, eval). */
export interface DependancesTamis {
  readonly orqea: OrqeaClient;
  /** Modèle de l'utilisateur, résolu par le socle (`ModelResolver`) ; lève s'il n'y en a pas. */
  readonly resolveModel: (ctx: UserContext) => Promise<ResolvedModel>;
  readonly quota: AiQuota;
  readonly notifier: Notifier;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly stockage: StockageTamis;
  readonly systemPrompt: string;
  readonly config?: Partial<ConfigTamis>;
  readonly nouvelId?: (prefixe: string) => string;
  /** Registre d'outils ; par défaut le registre du socle (`createDefaultRegistry`, qui contient les outils de Tamis). */
  readonly registre?: ToolRegistry;
  /** Politique de liens du socle (les outils de Tamis n'en produisent pas). */
  readonly links?: LinkPolicy;
}

/** Contexte branché sur le client Orqea : celui des routes de l'interface (session de l'utilisateur). */
export interface ContexteTamisClient extends ContexteTamis {
  readonly orqea: OrqeaClient;
}

export function nouvelIdParDefaut(prefixe: string): string {
  return `${prefixe}_${crypto.randomUUID()}`;
}

export function completerDependances(deps: DependancesTamis): ContexteTamisClient {
  const registre = deps.registre ?? createDefaultRegistry();
  const links = deps.links ?? createLinkPolicy({ publicOrigin: "https://orqea.dev" });
  return {
    orqea: deps.orqea,
    resolveModel: deps.resolveModel,
    quota: deps.quota,
    notifier: deps.notifier,
    logger: deps.logger,
    clock: deps.clock,
    stockage: deps.stockage,
    systemPrompt: deps.systemPrompt,
    config: { ...CONFIG_TAMIS, ...deps.config },
    nouvelId: deps.nouvelId ?? nouvelIdParDefaut,
    lecteur: (ctx) => deps.orqea.reader(ctx),
    outils: (_ctx, noms) => registre.toolsetFor({ id: AGENT_ID, tools: noms }, { orqea: deps.orqea, links, now: () => deps.clock.now() }),
  };
}

/** Motif d'arrêt du socle quand le quota IA du plan est refusé au premier tour du modèle. */
export const ARRET_QUOTA = "quota_exceeded";

export type MotifRefus =
  | "board_chiffre"
  | "board_inaccessible"
  | "delegation_invalide"
  | "delegation_revoquee"
  | "carte_introuvable";

export type IssueRun =
  | { readonly statut: "ignore"; readonly motif: MotifIgnore }
  | { readonly statut: "refuse"; readonly motif: MotifRefus }
  | { readonly statut: "en_attente"; readonly motif: MotifAttente }
  | {
      readonly statut: "trie";
      readonly issue: "applique" | "suggere";
      readonly triId: string;
      readonly gestes: number;
      readonly suggestions: number;
    }
  | { readonly statut: "a_votre_attention"; readonly motif: tamis.MotifAttention; readonly triId: string };

export interface OptionsTri {
  /** Numéro de tentative (1 pour l'événement, plus pour la file d'attente). */
  readonly tentative: number;
}

/**
 * Journal de Tamis par le logger du socle : métadonnées de la liste blanche seulement
 * (`ALLOWED_FIELDS`). Les ids de carte, de board et de délégation n'y sont pas admis :
 * l'identifiant du tri (`runId`) relie le journal du Pod au journal des tris.
 */
export function journaliser(
  t: Pick<ContexteTamis, "logger">,
  ctx: UserContext,
  evenement: string,
  champs: LogFields,
  niveau: "debug" | "info" | "warn" | "error" = "info",
): void {
  t.logger[niveau](evenement, {
    correlationId: ctx.correlationId,
    agent: AGENT_ID,
    userId: ctx.user.id,
    trigger: ctx.trigger,
    ...champs,
  });
}

/** Lit et met à jour l'état mémorisé de la délégation (première vue, début de V2). */
export async function chargerEtat(t: ContexteTamis, politique: PolitiqueTamis): Promise<EtatDelegation> {
  const avant = await t.stockage.delegations.obtenir(politique.delegationId);
  const apres = etatAJour(politique, avant, t.clock.now());
  if (apres !== avant) await t.stockage.delegations.enregistrer(apres);
  return apres;
}

/** Quota épuisé : tri suspendu et signalé au propriétaire, une fois par jour au plus. */
export async function suspendrePourQuota(t: ContexteTamis, ctx: UserContext, politique: PolitiqueTamis): Promise<void> {
  const maintenant = t.clock.now();
  const jour = jourLocal(maintenant, politique.fuseau);
  const etat = await chargerEtat(t, politique);
  const dejaSignale = etat.dernierSignalement === jour;
  await t.stockage.delegations.enregistrer({
    ...etat,
    suspendue: etat.suspendue ?? { motif: "quota", depuis: maintenant.toISOString() },
    dernierSignalement: jour,
  });
  if (!dejaSignale) {
    await t.notifier.notify(ctx, {
      kind: "alert",
      incident: true,
      title: "Tri Tamis suspendu",
      body:
        "Le quota IA de votre plan est épuisé : Tamis met les nouvelles cartes en attente et reprendra le tri " +
        "automatiquement dès que le quota le permettra.",
    });
    journaliser(t, ctx, "tamis.quota_epuise", { reason: "quota" }, "warn");
  }
}

/** Le modèle a répondu : une suspension pour quota est levée, et la reprise signalée. */
export async function reprendreSiSuspendu(t: ContexteTamis, ctx: UserContext, politique: PolitiqueTamis): Promise<void> {
  const etat = await chargerEtat(t, politique);
  if (!etat.suspendue) return;
  const { suspendue: _levee, ...reste } = etat;
  await t.stockage.delegations.enregistrer(reste);
  await t.notifier.notify(ctx, {
    kind: "alert",
    title: "Tri Tamis repris",
    body: "Le quota IA est de nouveau disponible : Tamis reprend le tri des cartes en attente.",
  });
  journaliser(t, ctx, "tamis.quota_repris", { reason: "quota" });
}

/**
 * Trie une carte : réservation de la clé carte + révision, contrôles, chargement
 * déterministe, appel au modèle, journal.
 */
export async function trierCarte(
  t: ContexteTamis,
  ctx: UserContext,
  politique: PolitiqueTamis,
  evenement: EvenementCarte,
  options: OptionsTri,
): Promise<IssueRun> {
  const debut = t.clock.now();
  const cle = cleIdempotence(evenement.cardId, evenement.revision);
  const reservation = await t.stockage.idempotence.reserver(cle, t.config.verrouMs);
  let issue: IssueRun;
  if (reservation !== "reservee") {
    issue = { statut: "ignore", motif: reservation === "deja_traitee" ? "deja_traite" : "en_cours" };
  } else {
    try {
      issue = await trierCarteReservee(t, ctx, politique, evenement, options, cle);
    } catch (erreur) {
      await t.stockage.idempotence.liberer(cle);
      journaliser(t, ctx, "tamis.erreur", { errorName: erreur instanceof Error ? erreur.name : "inconnue" }, "error");
      issue = await reporter(t, politique, evenement, "indisponible", options.tentative, cle);
    }
  }
  journaliser(t, ctx, "tamis.run", {
    runId: "triId" in issue ? issue.triId : undefined,
    outcome: issue.statut,
    reason: "motif" in issue ? issue.motif : undefined,
    attempt: options.tentative,
    count: issue.statut === "trie" ? issue.gestes : 0,
    items: issue.statut === "trie" ? issue.suggestions : 0,
    source: evenement.source,
    durationMs: t.clock.now().getTime() - debut.getTime(),
  });
  return issue;
}

async function reporter(
  t: ContexteTamis,
  politique: PolitiqueTamis,
  evenement: EvenementCarte,
  motif: MotifAttente,
  tentative: number,
  cle: string,
): Promise<IssueRun> {
  await t.stockage.file.ajouter({
    cle,
    delegationId: politique.delegationId,
    evenement,
    motif,
    ajouteLe: t.clock.now().toISOString(),
    tentatives: motif === "indisponible" ? tentative : Math.max(0, tentative - 1),
  });
  await t.stockage.idempotence.liberer(cle);
  return { statut: "en_attente", motif };
}

async function trierCarteReservee(
  t: ContexteTamis,
  ctx: UserContext,
  politique: PolitiqueTamis,
  evenement: EvenementCarte,
  options: OptionsTri,
  cle: string,
): Promise<IssueRun> {
  const terminer = () => t.stockage.idempotence.terminer(cle, evenement.cardId);
  const attendre = (motif: MotifAttente) => reporter(t, politique, evenement, motif, options.tentative, cle);
  const debut = t.clock.now();
  const echeance = debut.getTime() + t.config.delaiSuggestionMs - t.config.margeMs;
  // Lecteur GET du socle, lié au jeton de la délégation (jamais visible ici).
  const lecteur = t.lecteur(ctx);

  // 1. Le board d'abord : chiffré ou inaccessible, on s'arrête sans rien lire d'autre (SEC-13).
  const portee = await tamis.preparerPorteeLecture(lecteur, politique.boardId, politique.routage ? politique.boardsRoutage : []);
  if (!portee.ok) {
    if (portee.error === "unavailable") return attendre("indisponible");
    await terminer();
    const motif: MotifRefus =
      portee.error === "board_chiffre" ? "board_chiffre" : portee.error === "unauthorized" ? "delegation_revoquee" : "board_inaccessible";
    return { statut: "refuse", motif };
  }

  // 2. Quota IA du propriétaire de la délégation : épuisé, on met en attente et on le dit.
  const quota = await t.quota.check(ctx);
  if (!quota.ok) {
    await suspendrePourQuota(t, ctx, politique);
    return attendre("quota");
  }

  // 3. Chargement déterministe par le code.
  const lue = await tamis.lireCarteDansPortee(portee.data, lecteur, evenement.cardId);
  if (!lue.ok) {
    if (lue.error === "unavailable" || lue.error === "reponse_invalide") return attendre("indisponible");
    await terminer();
    return { statut: "refuse", motif: lue.error === "unauthorized" ? "delegation_revoquee" : "carte_introuvable" };
  }
  const carte = lue.data;
  if (carte.archivee) {
    await terminer();
    return { statut: "ignore", motif: "carte_archivee" };
  }
  if (carte.listId !== politique.listeId) {
    await terminer();
    return { statut: "ignore", motif: "deja_range" };
  }

  // 4. Plafond journalier par board, compté sur les cartes réellement à trier : au-delà, file d'attente.
  const jour = jourLocal(debut, politique.fuseau);
  const compteur = await t.stockage.compteurs.incrementerSiSous(`plafond:${politique.boardId}:${jour}`, t.config.plafondJournalier);
  if (!compteur.accepte) return attendre("plafond");

  const [listes, etiquettes, priorites] = await Promise.all([
    tamis.lireListesDansPortee(portee.data, lecteur, politique.boardId),
    tamis.lireEtiquettesDansPortee(portee.data, lecteur, politique.boardId),
    tamis.lirePrioritesDansPortee(portee.data, lecteur, politique.boardId),
  ]);
  if (!listes.ok || !etiquettes.ok || !priorites.ok) return attendre("indisponible");
  const vocabulaire: tamis.Vocabulaire = {
    boardId: politique.boardId,
    listes: [...listes.data].sort((a, b) => a.position - b.position),
    etiquettes: etiquettes.data,
    priorites: [...priorites.data].sort((a, b) => a.rang - b.rang),
  };
  const listeSurveillee = vocabulaire.listes.find((l) => l.id === politique.listeId);
  if (!listeSurveillee) {
    await terminer();
    return { statut: "refuse", motif: "delegation_invalide" };
  }

  // Candidats doublons : recherche bornée au board de la carte.
  let candidats: tamis.CarteTrouvee[] = [];
  const requete = tamis.requeteDoublons(carte.titre, carte.description);
  if (requete !== "") {
    const trouvees = await tamis.chercherDoublons(portee.data, lecteur, requete);
    if (trouvees.ok) candidats = trouvees.data.filter((c) => c.id !== carte.id).slice(0, t.config.candidatsDoublonsMax);
  }

  // Boards de routage (V3) : métadonnées et première liste seulement.
  const routage: tamis.BoardRoutage[] = [];
  if (politique.routage) {
    for (const board of portee.data.routage) {
      const listesCible = await tamis.lireListesDansPortee(portee.data, lecteur, board.id);
      const entree = listesCible.ok ? [...listesCible.data].sort((a, b) => a.position - b.position)[0] : undefined;
      if (entree) routage.push({ id: board.id, titre: board.titre ?? "", listeEntreeId: entree.id });
    }
  }

  // 5. Mode : suggestion (V1, ou V2 en période d'essai) ou tri appliqué (V2).
  const etat = await chargerEtat(t, politique);
  const essai = etatEssai(politique, etat, debut, t.config);
  const v2Active = politique.v2Demandee && !essai.actif;

  const cadre: tamis.CadreTri = {
    vocabulaire,
    carte,
    listeSurveilleeId: politique.listeId,
    candidatsDoublons: candidats.map((c) => c.id),
  };
  const porteeRun: tamis.PorteeRun = {
    runId: t.nouvelId("tri"),
    delegationId: politique.delegationId,
    proprietaireId: politique.proprietaireId,
    boardId: politique.boardId,
    listeSurveilleeId: politique.listeId,
    cardId: carte.id,
    revision: carte.revision,
    dryRun: essai.actif,
    gestesDelegues: v2Active ? politique.gestes : [],
    candidatsDoublons: cadre.candidatsDoublons,
    boardsRoutage: routage,
    annulationJours: t.config.annulationJours,
  };
  const ports: tamis.PortsTamis = {
    enregistrerSuggestion: (s) => t.stockage.suggestions.enregistrer(s),
    enregistrerTri: (e) => t.stockage.journal.enregistrer(e),
    noterRevisionProduite: (cardId, revision) => t.stockage.idempotence.noterRevisionProduite(cardId, revision),
    maintenant: () => t.clock.now(),
    nouvelId: (prefixe) => t.nouvelId(prefixe),
  };
  const compteRendu = tamis.nouveauCompteRendu();
  const etatRun: tamis.EtatRun = { portee: porteeRun, cadre, ports, compteRendu };
  const outilFinal: tamis.NomOutilTamis = v2Active ? "apply_triage" : "propose_triage";
  const noms: tamis.NomOutilTamis[] = [outilFinal];
  if (politique.fusion && candidats.length > 0) noms.push("propose_merge");
  if (politique.routage && routage.length > 0) noms.push("propose_move_board");
  // Outils de l'exécution : exécutés par le registre du socle (droits, délégation, objet strict, journal),
  // montrés au modèle avec les schémas en liste fermée de cette carte.
  const registre = t.outils(ctx, noms);
  const outils: AgentToolset = { ...registre, specs: tamis.specsDuRun(noms, etatRun) };

  // 6. Le modèle, avec ce qui reste du délai de 30 s.
  let modele: ModeleExecution;
  try {
    modele = await t.resolveModel(ctx);
  } catch (erreur) {
    journaliser(t, ctx, "tamis.modele_indisponible", { runId: porteeRun.runId, errorName: erreur instanceof Error ? erreur.name : "inconnue" }, "warn");
    return attendre("indisponible");
  }
  const boucle = await tamis.executerDansRun(etatRun, () =>
    executerBoucle({
      fournisseur: modele.provider,
      modele: modele.model,
      ...(modele.effort ? { effort: modele.effort } : {}),
      systeme: t.systemPrompt,
      premierMessage: construirePremierMessage({
        carte,
        titreBoard: portee.data.board.titre ?? "",
        listeSurveillee,
        vocabulaire,
        listesCibles: tamis.listesCibles(cadre),
        candidats,
        routage,
        outilFinal,
        fusion: noms.includes("propose_merge"),
        changementBoard: noms.includes("propose_move_board"),
        descriptionMax: t.config.descriptionMax,
      }),
      outils,
      outilFinal,
      estTermine: () => compteRendu.triTermine,
      ctx,
      logger: t.logger.child({ correlationId: ctx.correlationId, agent: AGENT_ID, runId: porteeRun.runId }),
      maxIterations: t.config.maxIterations,
      echeance,
      maxTokens: t.config.maxTokensSortie,
      appelsParTour: t.config.appelsParTour,
      delaiOutilMs: t.config.delaiOutilMs,
      horloge: t.clock,
    }),
  );
  journaliser(t, ctx, "tamis.modele", {
    runId: porteeRun.runId,
    outcome: boucle.fin,
    model: modele.model,
    source: modele.source,
    iterations: boucle.iterations,
    toolCalls: boucle.appelsOutils,
    tokensIn: boucle.usage.inputTokens,
    tokensOut: boucle.usage.outputTokens,
  });
  const modeleAtteint = boucle.usage.inputTokens + boucle.usage.outputTokens > 0;
  if (modeleAtteint) {
    t.budget?.noter(boucle.usage);
    await t.quota.consume(ctx, boucle.usage);
  }
  // Quota refusé par le socle au premier tour du modèle (exécution différée) : la carte attend, le
  // propriétaire est prévenu ; rien n'a été demandé au modèle.
  if (!modeleAtteint && t.arret?.() === ARRET_QUOTA) {
    await suspendrePourQuota(t, ctx, politique);
    return attendre("quota");
  }
  // Autre arrêt du socle avant toute réponse du modèle (temps, jetons, arrêt de la passerelle) : la
  // carte attend le lot suivant, sans que cette tentative compte.
  if (!modeleAtteint && t.arret?.()) return reporter(t, politique, evenement, "indisponible", options.tentative - 1, cle);
  if (modeleAtteint) await reprendreSiSuspendu(t, ctx, politique);

  // 7. Journal et clé d'idempotence.
  return conclure(t, porteeRun, compteRendu, boucle.fin, options, politique, evenement, cle);
}

async function conclure(
  t: ContexteTamis,
  portee: tamis.PorteeRun,
  compteRendu: tamis.CompteRenduRun,
  fin: FinBoucle,
  options: OptionsTri,
  politique: PolitiqueTamis,
  evenement: EvenementCarte,
  cle: string,
): Promise<IssueRun> {
  const maintenant = t.clock.now();
  const existante = await t.stockage.journal.obtenir(portee.runId);
  const enregistrer = async (issue: tamis.EntreeJournal["issue"], motif?: tamis.MotifAttention) => {
    const entree = tamis.entreeJournal(portee, compteRendu, maintenant, issue, motif);
    await t.stockage.journal.enregistrer(
      existante?.annulableJusqua ? { ...entree, creeLe: existante.creeLe, annulableJusqua: existante.annulableJusqua } : entree,
    );
    await t.stockage.idempotence.terminer(cle, portee.cardId);
  };

  if (fin === "termine") {
    if (compteRendu.conflit || compteRendu.echecEcriture) {
      const motif: tamis.MotifAttention = compteRendu.conflit ? "conflit" : "echec_ecriture";
      await enregistrer("a_votre_attention", motif);
      return { statut: "a_votre_attention", motif, triId: portee.runId };
    }
    const issue = compteRendu.gestes.length > 0 ? "applique" : "suggere";
    await enregistrer(issue);
    return {
      statut: "trie",
      issue,
      triId: portee.runId,
      gestes: compteRendu.gestes.length,
      suggestions: compteRendu.suggestionIds.length,
    };
  }
  if ((fin === "delai_depasse" || fin === "modele_indisponible") && options.tentative < t.config.tentativesMax) {
    return reporter(t, politique, evenement, "indisponible", options.tentative, cle);
  }
  const motif: tamis.MotifAttention = fin === "delai_depasse" || fin === "modele_indisponible" ? "echecs_repetes" : fin;
  await enregistrer("a_votre_attention", motif);
  return { statut: "a_votre_attention", motif, triId: portee.runId };
}
