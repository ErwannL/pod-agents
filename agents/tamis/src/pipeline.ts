/**
 * Pipeline de tri d'une carte. Le code, pas le modèle, charge la carte, le
 * vocabulaire du board et les candidats doublons ; le modèle n'a ensuite qu'un
 * outil final à appeler. Idempotence (carte + révision), plafond journalier, quota
 * du propriétaire de la délégation et board chiffré sont tranchés ici, avant tout
 * appel au modèle.
 */
import type {
  BoardRoutage,
  Carte,
  CarteTrouvee,
  CompteRenduRun,
  EntreeJournal,
  Etiquette,
  Liste,
  MotifAttention,
  PorteeRun,
  PortsTamis,
  Priorite,
} from "../../../packages/tools/src/tamis/index.js";
import {
  entreeJournal,
  listesCibles,
  nouveauCompteRendu,
  outilApplyTriage,
  outilGetTask,
  outilListLabels,
  outilListLists,
  outilListPriorities,
  outilProposeMerge,
  outilProposeMoveBoard,
  outilProposeTriage,
  outilSearchTasks,
  preparerPorteeLecture,
  requeteDoublons,
} from "../../../packages/tools/src/tamis/index.js";
import type { FinBoucle } from "./boucle.js";
import { executerBoucle } from "./boucle.js";
import type { ConfigTamis } from "./config.js";
import { CONFIG_TAMIS, jourLocal } from "./config.js";
import type { MotifIgnore } from "./declencheurs.js";
import { AGENT_ID, etatAJour, etatEssai, type PolitiqueTamis } from "./delegation.js";
import { construirePremierMessage } from "./message.js";
import type {
  AgentEvent,
  AiQuota,
  Clock,
  Logger,
  LogValue,
  ModelClient,
  Notifier,
  OrqeaClient,
  Result,
  ToolDeclaration,
  ToolEnv,
  UserContext,
} from "./socle.js";
import type { EtatDelegation, MotifAttente, StockageTamis } from "./stockage.js";
import { cleIdempotence } from "./declencheurs.js";

export interface DependancesTamis {
  readonly orqea: OrqeaClient;
  readonly resolveModel: (ctx: UserContext) => Promise<Result<ModelClient, "unavailable">>;
  readonly quota: AiQuota;
  readonly notifier: Notifier;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly stockage: StockageTamis;
  readonly systemPrompt: string;
  readonly config?: Partial<ConfigTamis>;
  readonly nouvelId?: (prefixe: string) => string;
}

/** Dépendances complétées des valeurs par défaut. */
export interface ContexteTamis extends DependancesTamis {
  readonly config: ConfigTamis;
  readonly nouvelId: (prefixe: string) => string;
}

export function completerDependances(deps: DependancesTamis): ContexteTamis {
  return {
    ...deps,
    config: { ...CONFIG_TAMIS, ...deps.config },
    nouvelId: deps.nouvelId ?? ((prefixe) => `${prefixe}_${crypto.randomUUID()}`),
  };
}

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
  | { readonly statut: "a_votre_attention"; readonly motif: MotifAttention; readonly triId: string };

export interface OptionsTri {
  /** Numéro de tentative (1 pour l'événement, plus pour la file d'attente). */
  readonly tentative: number;
}

function journaliser(t: ContexteTamis, ctx: UserContext, event: string, data: Record<string, LogValue>, extra?: {
  outcome?: string;
  durationMs?: number;
  tool?: string;
  level?: "info" | "warn" | "error";
}): void {
  t.logger.log({
    level: extra?.level ?? "info",
    event,
    agentId: AGENT_ID,
    userId: ctx.user.id,
    correlationId: ctx.correlationId,
    ...(extra?.tool ? { tool: extra.tool } : {}),
    ...(extra?.outcome ? { outcome: extra.outcome } : {}),
    ...(extra?.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
    data,
  });
}

/** Lit et met à jour l'état mémorisé de la délégation (première vue, début de V2). */
export async function chargerEtat(
  t: ContexteTamis,
  politique: PolitiqueTamis,
): Promise<EtatDelegation> {
  const avant = await t.stockage.delegations.obtenir(politique.delegationId);
  const apres = etatAJour(politique, avant, t.clock.now());
  if (apres !== avant) await t.stockage.delegations.enregistrer(apres);
  return apres;
}

/** Quota épuisé : tri suspendu et signalé au propriétaire, une fois par jour au plus. */
export async function suspendrePourQuota(
  t: ContexteTamis,
  ctx: UserContext,
  politique: PolitiqueTamis,
): Promise<void> {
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
    journaliser(t, ctx, "tamis.quota_epuise", { delegationId: politique.delegationId }, { level: "warn" });
  }
}

async function lireAvecOutil<T>(
  t: ContexteTamis,
  outil: ToolDeclaration<T>,
  args: unknown,
  env: ToolEnv,
): Promise<Awaited<ReturnType<ToolDeclaration<T>["handler"]>>> {
  const debut = t.clock.now().getTime();
  const resultat = await outil.handler(args, env);
  journaliser(
    t,
    env.ctx,
    "tool.call",
    { appelant: "pipeline" },
    {
      tool: outil.name,
      outcome: resultat.ok ? "ok" : resultat.error,
      durationMs: t.clock.now().getTime() - debut,
    },
  );
  return resultat;
}

/**
 * Trie une carte : réservation de la clé carte + révision, contrôles, chargement
 * déterministe, appel au modèle, journal.
 */
export async function trierCarte(
  t: ContexteTamis,
  ctx: UserContext,
  politique: PolitiqueTamis,
  evenement: AgentEvent,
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
      journaliser(
        t,
        ctx,
        "tamis.erreur",
        { erreur: erreur instanceof Error ? erreur.name : "inconnue", cardId: evenement.cardId },
        { level: "error" },
      );
      issue = await reporter(t, politique, evenement, "indisponible", options.tentative, cle);
    }
  }
  journaliser(
    t,
    ctx,
    "tamis.run",
    {
      cardId: evenement.cardId,
      revision: evenement.revision,
      boardId: evenement.boardId,
      delegationId: politique.delegationId,
      tentative: options.tentative,
      motif: "motif" in issue ? issue.motif : null,
      gestes: issue.statut === "trie" ? issue.gestes : 0,
    },
    { outcome: issue.statut, durationMs: t.clock.now().getTime() - debut.getTime() },
  );
  return issue;
}

async function reporter(
  t: ContexteTamis,
  politique: PolitiqueTamis,
  evenement: AgentEvent,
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
  evenement: AgentEvent,
  options: OptionsTri,
  cle: string,
): Promise<IssueRun> {
  const terminer = () => t.stockage.idempotence.terminer(cle, evenement.cardId);
  const debut = t.clock.now();
  const echeance = debut.getTime() + t.config.delaiSuggestionMs - t.config.margeMs;

  // 1. Le board d'abord : chiffré ou inaccessible, on s'arrête sans rien lire d'autre (SEC-13).
  const portee = await preparerPorteeLecture(
    t.orqea,
    ctx,
    politique.boardId,
    politique.routage ? politique.boardsRoutage : [],
  );
  if (!portee.ok) {
    if (portee.error === "unavailable") return reporter(t, politique, evenement, "indisponible", options.tentative, cle);
    await terminer();
    const motif: MotifRefus =
      portee.error === "board_chiffre"
        ? "board_chiffre"
        : portee.error === "unauthorized"
          ? "delegation_revoquee"
          : "board_inaccessible";
    return { statut: "refuse", motif };
  }

  // 2. Quota IA du propriétaire de la délégation : épuisé, on met en attente et on le dit.
  const quota = await t.quota.check(ctx);
  if (!quota.ok) {
    await suspendrePourQuota(t, ctx, politique);
    return reporter(t, politique, evenement, "quota", options.tentative, cle);
  }

  // 3. Chargement déterministe par les outils de lecture, appelés par le code.
  const env: ToolEnv = { ctx, orqea: t.orqea };
  const lue = await lireAvecOutil(t, outilGetTask(portee.data), { taskId: evenement.cardId }, env);
  if (!lue.ok) {
    if (lue.error === "unavailable") return reporter(t, politique, evenement, "indisponible", options.tentative, cle);
    await terminer();
    return { statut: "refuse", motif: lue.error === "unauthorized" ? "delegation_revoquee" : "carte_introuvable" };
  }
  const carte: Carte = lue.data;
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
  const compteur = await t.stockage.compteurs.incrementerSiSous(
    `plafond:${politique.boardId}:${jour}`,
    t.config.plafondJournalier,
  );
  if (!compteur.accepte) return reporter(t, politique, evenement, "plafond", options.tentative, cle);

  const boardArgs = { boardId: politique.boardId };
  const [listes, etiquettes, priorites] = await Promise.all([
    lireAvecOutil(t, outilListLists(portee.data), boardArgs, env),
    lireAvecOutil(t, outilListLabels(portee.data), boardArgs, env),
    lireAvecOutil(t, outilListPriorities(portee.data), boardArgs, env),
  ]);
  if (!listes.ok || !etiquettes.ok || !priorites.ok) {
    return reporter(t, politique, evenement, "indisponible", options.tentative, cle);
  }
  const vocabulaire = {
    boardId: politique.boardId,
    listes: [...(listes.data as Liste[])].sort((a, b) => a.position - b.position),
    etiquettes: etiquettes.data as Etiquette[],
    priorites: [...(priorites.data as Priorite[])].sort((a, b) => a.rang - b.rang),
  };
  const listeSurveillee = vocabulaire.listes.find((l) => l.id === politique.listeId);
  if (!listeSurveillee) {
    await terminer();
    return { statut: "refuse", motif: "delegation_invalide" };
  }

  // Candidats doublons : recherche bornée au board de la carte.
  let candidats: CarteTrouvee[] = [];
  const requete = requeteDoublons(carte.titre, carte.description);
  if (requete !== "") {
    const trouvees = await lireAvecOutil(
      t,
      outilSearchTasks(portee.data),
      { boardId: politique.boardId, query: requete },
      env,
    );
    if (trouvees.ok) {
      candidats = trouvees.data.filter((c) => c.id !== carte.id).slice(0, t.config.candidatsDoublonsMax);
    }
  }

  // Boards de routage (V3) : métadonnées et première liste seulement.
  const routage: BoardRoutage[] = [];
  if (politique.routage) {
    for (const board of portee.data.routage) {
      const listesCible = await lireAvecOutil(t, outilListLists(portee.data), { boardId: board.id }, env);
      const entree = listesCible.ok ? [...listesCible.data].sort((a, b) => a.position - b.position)[0] : undefined;
      if (entree) routage.push({ id: board.id, titre: board.titre ?? "", listeEntreeId: entree.id });
    }
  }

  // 5. Mode : suggestion (V1, ou V2 en période d'essai) ou tri appliqué (V2).
  const etat = await chargerEtat(t, politique);
  const essai = etatEssai(politique, etat, debut, t.config);
  const v2Active = politique.v2Demandee && !essai.actif;

  const cadre = {
    vocabulaire,
    carte,
    listeSurveilleeId: politique.listeId,
    candidatsDoublons: candidats.map((c) => c.id),
  };
  const porteeRun: PorteeRun = {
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
  const ports: PortsTamis = {
    enregistrerSuggestion: (s) => t.stockage.suggestions.enregistrer(s),
    enregistrerTri: (e) => t.stockage.journal.enregistrer(e),
    noterRevisionProduite: (cardId, revision) => t.stockage.idempotence.noterRevisionProduite(cardId, revision),
    maintenant: () => t.clock.now(),
    nouvelId: (prefixe) => t.nouvelId(prefixe),
  };
  const compteRendu: CompteRenduRun = nouveauCompteRendu();
  const depsEcriture = { portee: porteeRun, cadre, ports, compteRendu };
  const outilFinal = v2Active ? outilApplyTriage(depsEcriture) : outilProposeTriage(depsEcriture);
  const outils: ToolDeclaration[] = [outilFinal as ToolDeclaration];
  if (politique.fusion && candidats.length > 0) outils.push(outilProposeMerge(depsEcriture) as ToolDeclaration);
  if (politique.routage && routage.length > 0) outils.push(outilProposeMoveBoard(depsEcriture) as ToolDeclaration);

  // 6. Le modèle, avec ce qui reste du délai de 30 s.
  const modele = await t.resolveModel(ctx);
  if (!modele.ok) return reporter(t, politique, evenement, "indisponible", options.tentative, cle);
  const boucle = await executerBoucle({
    modele: modele.data,
    systeme: t.systemPrompt,
    premierMessage: construirePremierMessage({
      carte,
      titreBoard: portee.data.board.titre ?? "",
      listeSurveillee,
      vocabulaire,
      listesCibles: listesCibles(cadre),
      candidats,
      routage,
      outilFinal: v2Active ? "apply_triage" : "propose_triage",
      fusion: outils.some((o) => o.name === "propose_merge"),
      changementBoard: outils.some((o) => o.name === "propose_move_board"),
      descriptionMax: t.config.descriptionMax,
    }),
    outils,
    outilFinal: outilFinal.name,
    env,
    maxIterations: t.config.maxIterations,
    echeance,
    maxTokens: t.config.maxTokensSortie,
    horloge: t.clock,
    tracer: (trace) =>
      journaliser(
        t,
        ctx,
        "tool.call",
        { appelant: "modele" },
        { tool: trace.outil, outcome: trace.ok ? "ok" : (trace.erreur ?? "erreur"), durationMs: trace.dureeMs },
      ),
  });
  if (boucle.usage.inputTokens + boucle.usage.outputTokens > 0) await t.quota.consume(ctx, boucle.usage);

  // 7. Journal et clé d'idempotence.
  return conclure(t, porteeRun, compteRendu, boucle.fin, options, politique, evenement, cle);
}

async function conclure(
  t: ContexteTamis,
  portee: PorteeRun,
  compteRendu: CompteRenduRun,
  fin: FinBoucle,
  options: OptionsTri,
  politique: PolitiqueTamis,
  evenement: AgentEvent,
  cle: string,
): Promise<IssueRun> {
  const maintenant = t.clock.now();
  const existante = await t.stockage.journal.obtenir(portee.runId);
  const enregistrer = async (issue: EntreeJournal["issue"], motif?: MotifAttention) => {
    const entree = entreeJournal(portee, compteRendu, maintenant, issue, motif);
    await t.stockage.journal.enregistrer(
      existante?.annulableJusqua
        ? { ...entree, creeLe: existante.creeLe, annulableJusqua: existante.annulableJusqua }
        : entree,
    );
    await t.stockage.idempotence.terminer(cle, portee.cardId);
  };

  if (fin === "termine") {
    if (compteRendu.conflit || compteRendu.echecEcriture) {
      const motif: MotifAttention = compteRendu.conflit ? "conflit" : "echec_ecriture";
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
  const motif: MotifAttention =
    fin === "delai_depasse" || fin === "modele_indisponible" ? "echecs_repetes" : fin;
  await enregistrer("a_votre_attention", motif);
  return { statut: "a_votre_attention", motif, triId: portee.runId };
}
