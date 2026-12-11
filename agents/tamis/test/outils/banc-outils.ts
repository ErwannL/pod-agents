/**
 * Banc des outils de Tamis : un monde de démonstration (Paul = A, Léa = B), une
 * exécution liée (`executerDansRun`) et le registre de Tamis, appelé comme le fait la
 * boucle (`toolsetFor(...).execute`) : droits du registre, puis contrôles du handler.
 */
import {
  createLinkPolicy,
  createMemoryLogger,
  type OrqeaClient,
  type ToolExecutionResult,
  type UserContext,
} from "@pod/core";
import { tamis } from "@pod/tools";
import { creerRegistreTamis } from "../../src/registre.ts";
import { A, BOARDS, creerMondeDemo, delegationTamis, LISTES } from "../simulation/monde-demo.ts";
import type { OrqeaSimule } from "../simulation/orqea-simule.ts";

export interface Options {
  readonly allowedWrites?: tamis.Geste[];
  readonly dryRun?: boolean;
  readonly candidats?: number[];
  /** Carte visée par l'exécution (par défaut : une nouvelle carte de Paul dans « À trier »). */
  readonly cardId?: number;
  readonly prioriteInitiale?: number | null;
  /** Délégation d'Orqea (par défaut : celle de Paul sur « À trier », gestes `allowedWrites`). */
  readonly delegation?: Parameters<typeof delegationTamis>[1];
}

export const MAINTENANT = new Date("2026-12-10T09:00:00Z");
export const TOUS_LES_OUTILS = ["propose_triage", "apply_triage", "propose_merge", "propose_move_board"] as const;

export async function banc(o: Options = {}) {
  const { orqea } = creerMondeDemo();
  const allowedWrites = o.allowedWrites ?? [];
  delegationTamis(orqea, { allowedWrites, ...o.delegation });
  const { carte } = orqea.creerCarte({
    listId: LISTES.aTrier,
    titre: "Le paiement échoue sur iPhone",
    description: "Le bouton Payer tourne sans fin.",
    source: "form",
    prioriteId: o.prioriteInitiale ?? null,
  });
  const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
  const vocabulaire = await tamis.chargerVocabulaire(orqea.client().reader(ctx), BOARDS.produit);
  if (!vocabulaire.ok) throw new Error(vocabulaire.error);
  const cardId = o.cardId ?? carte.id;
  const candidats = o.candidats ?? [1001, 1012];
  const suggestions: tamis.Suggestion[] = [];
  const journal = new Map<string, tamis.EntreeJournal>();
  const revisions: string[] = [];
  let compteur = 0;
  const etat: tamis.EtatRun = {
    portee: {
      runId: "tri_test",
      delegationId: "del_paul_produit",
      proprietaireId: String(A.id),
      boardId: BOARDS.produit,
      listeSurveilleeId: LISTES.aTrier,
      cardId,
      revision: 1,
      dryRun: o.dryRun ?? false,
      gestesDelegues: allowedWrites,
      candidatsDoublons: candidats,
      boardsRoutage: [
        { id: BOARDS.compta, titre: "Compta", listeEntreeId: LISTES.comptaEntrees },
        { id: BOARDS.marketing, titre: "Marketing", listeEntreeId: LISTES.marketingIdees },
      ],
      annulationJours: 7,
    },
    cadre: {
      vocabulaire: vocabulaire.data,
      carte: { id: cardId, boardId: BOARDS.produit, listId: LISTES.aTrier, etiquetteIds: [], prioriteId: null },
      listeSurveilleeId: LISTES.aTrier,
      candidatsDoublons: candidats,
    },
    ports: {
      enregistrerSuggestion: async (s) => void suggestions.push(s),
      enregistrerTri: async (e) => void journal.set(e.id, e),
      noterRevisionProduite: async (id, rev) => void revisions.push(`${id}:${rev}`),
      maintenant: () => MAINTENANT,
      nouvelId: (prefixe) => `${prefixe}_${++compteur}`,
    },
    compteRendu: tamis.nouveauCompteRendu(),
  };
  const logger = createMemoryLogger("debug");
  /** Appelle un outil comme le ferait la boucle de Tamis : registre du socle, état de l'exécution lié. */
  const appeler = (
    name: string,
    input: unknown,
    options: { ctx?: UserContext; client?: OrqeaClient; lie?: boolean } = {},
  ): Promise<ToolExecutionResult> => {
    const outils = creerRegistreTamis().toolsetFor(
      { id: "tamis", tools: TOUS_LES_OUTILS },
      { orqea: options.client ?? orqea.client(), links: createLinkPolicy({ publicOrigin: "https://orqea.test" }), now: () => MAINTENANT },
    );
    const executer = () =>
      outils.execute(
        { callId: `appel_${++compteur}`, name, input },
        { ctx: options.ctx ?? ctx, signal: new AbortController().signal, logger, timeoutMs: 5_000 },
      );
    // `lie: false` : appel hors d'une exécution de Tamis (comme une sonde ou un appel forgé).
    return options.lie === false ? executer() : tamis.executerDansRun(etat, executer);
  };
  const carteSim = orqea.cartes.get(carte.id);
  if (!carteSim) throw new Error("Carte absente");
  return { orqea, ctx, etat, appeler, carte: carteSim, suggestions, journal, revisions, logger };
}

export const tri = {
  labelIds: [201, 202],
  priorityId: 301,
  listId: LISTES.bugs,
  duplicateIds: [1001],
  missing: [],
  confidence: "haute",
  reason: "Paiement en échec sur iPhone.",
};

/** Code d'erreur rendu au modèle, ou « ok ». */
export function issue(r: ToolExecutionResult): string {
  if (!r.isError) return "ok";
  const contenu = JSON.parse(r.content) as { error?: string };
  return contenu.error ?? r.outcome;
}

export function donnees<T>(r: ToolExecutionResult): T {
  return JSON.parse(r.content) as T;
}

export function ecritures(orqea: OrqeaSimule) {
  return orqea.appels.filter((a) => a.method !== "GET");
}
