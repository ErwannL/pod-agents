/**
 * Types partagés et ports des outils d'écriture de Tamis. Les outils ne connaissent
 * que ces ports ; le stockage réel (base du Pod, Redis) est branché par l'agent
 * (`agents/tamis/src/stockage.ts`).
 */
import type { Proposal } from "@pod/proposals";
import type { CodeManquant, Confiance } from "./vocabulaire.ts";

/** Gestes que l'utilisateur peut cocher dans la délégation (V2). */
export const GESTES_DELEGABLES = ["label", "priority", "move_same_board"] as const;
export type Geste = (typeof GESTES_DELEGABLES)[number];

export function estGeste(valeur: unknown): valeur is Geste {
  return GESTES_DELEGABLES.some((g) => g === valeur);
}

/**
 * Gestes cochés par l'utilisateur, dans les réglages de la délégation (`Delegation.options`
 * du socle) : `"tamis.gestes": "label,priority,move_same_board"`. Le registre du socle
 * exige en plus `apply_triage` dans `writesWithoutConfirmation`.
 *
 * Pourquoi pas `apply_triage:<geste>` dans `writesWithoutConfirmation` : la passerelle
 * n'y admet que des noms d'outils (`[a-z0-9_]`) et refuse toute la délégation sinon.
 * ATTENDU DU SOCLE : une granularité des écritures déléguées plus fine que l'outil (voir
 * agents/tamis/DECISIONS.md, « Branchement sur l'exécuteur différé »).
 */
export const OPTION_GESTES = "tamis.gestes";

/** Valeur de l'option `tamis.gestes` pour ces gestes (simulation d'Orqea, tests). */
export function optionGestes(gestes: readonly Geste[]): string {
  return GESTES_DELEGABLES.filter((g) => gestes.includes(g)).join(",");
}

/** Gestes que la délégation autorise sans confirmation ; aucun sans `apply_triage` lui-même. */
export function gestesDeLaDelegation(
  delegation: {
    readonly writesWithoutConfirmation: readonly string[];
    readonly options?: Readonly<Record<string, string | number | boolean>> | undefined;
  } | null,
): Geste[] {
  if (!delegation || !delegation.writesWithoutConfirmation.includes("apply_triage")) return [];
  const brut = delegation.options?.[OPTION_GESTES];
  if (typeof brut !== "string") return [];
  const coches = new Set(brut.split(",").map((g) => g.trim()));
  return GESTES_DELEGABLES.filter((g) => coches.has(g));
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
  /** Utilisateur Orqea propriétaire de la délégation (id du socle, en texte). */
  readonly proprietaireId: string;
  readonly boardId: number;
  readonly listeId: number;
  readonly cardId: number;
  /** Révision de la carte au moment du tri. */
  readonly revision: number;
  readonly creeeLe: string;
  readonly statut: StatutSuggestion;
  readonly decideeLe?: string;
  readonly decideePar?: string;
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
  /**
   * Appels exacts que le front exécutera sur « Accepter », au format du socle
   * (`@pod/proposals` : un appel par proposition, jamais de DELETE).
   */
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
  readonly proprietaireId: string;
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
  readonly annuleePar?: string;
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
  readonly proprietaireId: string;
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
