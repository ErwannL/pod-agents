/**
 * Types partagés et ports des outils d'écriture de Tamis. Les outils ne connaissent
 * que ces ports ; le stockage réel (base du Pod, Redis) est branché par l'agent
 * (`agents/tamis/src/stockage.ts`).
 */
import type { Proposal } from "../../../../agents/tamis/src/socle.js";
import type { CodeManquant, Confiance } from "./vocabulaire.js";

/** Gestes que l'utilisateur peut cocher dans la délégation (V2). */
export const GESTES_DELEGABLES = ["label", "priority", "move_same_board"] as const;
export type Geste = (typeof GESTES_DELEGABLES)[number];

export function estGeste(valeur: unknown): valeur is Geste {
  return GESTES_DELEGABLES.some((g) => g === valeur);
}

/** Geste appliqué par `apply_triage`, avec l'état d'avant pour l'annulation. */
export interface GesteApplique {
  readonly type: Geste;
  /** Étiquette ajoutée, priorité posée ou liste d'arrivée. */
  readonly cible: number;
  /** Priorité ou liste d'avant ; `null` pour une étiquette (absente avant). */
  readonly avant: number | null;
  readonly revisionAvant: number;
  readonly revisionApres: number;
}

export type TypeSuggestion = "tri" | "fusion" | "changement_board";
export type StatutSuggestion = "en_attente" | "acceptee" | "ignoree";

export interface ReferenceTitree {
  readonly id: number;
  readonly titre: string;
}

export interface Suggestion {
  readonly id: string;
  readonly type: TypeSuggestion;
  readonly runId: string;
  readonly delegationId: string;
  readonly proprietaireId: number;
  readonly boardId: number;
  readonly listeId: number;
  readonly cardId: number;
  /** Révision de la carte au moment du tri. */
  readonly revision: number;
  readonly creeeLe: string;
  readonly statut: StatutSuggestion;
  readonly decideeLe?: string;
  readonly decideePar?: number;
  /** Suggestion émise pendant la période d'essai (dry run) de la V2. */
  readonly dryRun: boolean;
  readonly confiance: Confiance;
  readonly etiquettes: readonly ReferenceTitree[];
  readonly priorite: ReferenceTitree | null;
  readonly liste: ReferenceTitree | null;
  readonly doublonIds: readonly number[];
  readonly manquants: readonly CodeManquant[];
  readonly fusion?: { readonly principaleId: number; readonly relieesIds: readonly number[] };
  readonly boardCible?: ReferenceTitree;
  /** Texte brut nettoyé : une phrase, 200 caractères au plus. */
  readonly raison: string;
  /** Appels exacts que le front exécutera sur « Accepter ». */
  readonly propositions: readonly Proposal[];
}

export type IssueTri = "applique" | "suggere" | "a_votre_attention";

export type MotifAttention =
  | "iterations_epuisees"
  | "delai_depasse"
  | "modele_indisponible"
  | "refus_modele"
  | "conflit"
  | "echec_ecriture"
  | "echecs_repetes";

/** Une entrée du journal des tris : une carte, une exécution. */
export interface EntreeJournal {
  /** Identifiant du tri (= identifiant de l'exécution). */
  readonly id: string;
  readonly delegationId: string;
  readonly proprietaireId: number;
  readonly boardId: number;
  readonly listeId: number;
  readonly cardId: number;
  readonly revision: number;
  readonly creeLe: string;
  readonly issue: IssueTri;
  readonly motifAttention?: MotifAttention;
  readonly gestes: readonly GesteApplique[];
  readonly suggestionIds: readonly string[];
  readonly doublons: number;
  readonly refus: number;
  readonly dryRun: boolean;
  /** Présent dès qu'un geste a été appliqué : 7 jours après l'application. */
  readonly annulableJusqua?: string;
  readonly annuleeLe?: string;
  readonly annuleePar?: number;
}

/** Ce dont les outils d'écriture ont besoin pour persister, sans connaître le stockage. */
export interface PortsTamis {
  enregistrerSuggestion(suggestion: Suggestion): Promise<void>;
  /** Insère ou remplace l'entrée de même `id`. */
  enregistrerTri(entree: EntreeJournal): Promise<void>;
  /** Révision produite par une écriture de Tamis : elle ne redéclenchera jamais Tamis. */
  noterRevisionProduite(cardId: number, revision: number): Promise<void>;
  maintenant(): Date;
  nouvelId(prefixe: string): string;
}

export interface BoardRoutage {
  readonly id: number;
  readonly titre: string;
  /** Première liste du board cible, où la carte arriverait. */
  readonly listeEntreeId: number;
}

/** Périmètre d'une exécution, fixé par le code avant l'appel au modèle. */
export interface PorteeRun {
  readonly runId: string;
  readonly delegationId: string;
  readonly proprietaireId: number;
  readonly boardId: number;
  readonly listeSurveilleeId: number;
  readonly cardId: number;
  readonly revision: number;
  readonly dryRun: boolean;
  readonly gestesDelegues: readonly Geste[];
  readonly candidatsDoublons: readonly number[];
  readonly boardsRoutage: readonly BoardRoutage[];
  readonly annulationJours: number;
}

/** Ce que les outils ont fait pendant l'exécution, relu par le pipeline. */
export interface CompteRenduRun {
  triTermine: boolean;
  fusionProposee: boolean;
  changementBoardPropose: boolean;
  gestes: GesteApplique[];
  suggestionIds: string[];
  doublons: number;
  refus: number;
  conflit: boolean;
  echecEcriture: boolean;
  confiance: Confiance | null;
}

export function nouveauCompteRendu(): CompteRenduRun {
  return {
    triTermine: false,
    fusionProposee: false,
    changementBoardPropose: false,
    gestes: [],
    suggestionIds: [],
    doublons: 0,
    refus: 0,
    conflit: false,
    echecEcriture: false,
    confiance: null,
  };
}
