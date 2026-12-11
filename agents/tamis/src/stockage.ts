/**
 * Stockage propre à Tamis, dans le Pod (jamais dans la base d'Orqea, SEC-03).
 *
 * Ce fichier ne déclare que les interfaces. L'implémentation en mémoire
 * (`stockage-memoire.ts`) sert aux tests et au développement. Sous l'exécuteur
 * différé, l'idempotence est déjà dans le magasin de clés partagé de la passerelle
 * (`idempotenceDuMagasin`, `differe.ts`) ; le reste viendra avec le socle (attendu :
 * stockage persistant des agents différés) :
 * - suggestions, journal et état des délégations dans la base du Pod (90 jours,
 *   effacement à la demande) ;
 * - compteurs et file d'attente dans Redis, partagés entre instances (cahier
 *   commun : « tout état partagé passe par Redis »).
 */
import type { tamis } from "@pod/tools";
import type { EvenementCarte } from "./socle.ts";

type Suggestion = tamis.Suggestion;
type EntreeJournal = tamis.EntreeJournal;

export interface MagasinSuggestions {
  /** Insère ou remplace la suggestion de même `id`. */
  enregistrer(suggestion: Suggestion): Promise<void>;
  obtenir(id: string): Promise<Suggestion | undefined>;
  parCarte(cardId: number): Promise<Suggestion[]>;
  parListe(listeId: number): Promise<Suggestion[]>;
  decider(id: string, statut: "acceptee" | "ignoree", par: string, le: Date): Promise<Suggestion | undefined>;
}

export interface JournalTris {
  /** Insère ou remplace l'entrée de même `id`. */
  enregistrer(entree: EntreeJournal): Promise<void>;
  obtenir(id: string): Promise<EntreeJournal | undefined>;
  parListe(listeId: number): Promise<EntreeJournal[]>;
  parCarte(cardId: number): Promise<EntreeJournal[]>;
  marquerAnnulee(id: string, par: string, le: Date): Promise<EntreeJournal | undefined>;
}

export type Reservation = "reservee" | "deja_traitee" | "en_cours";

/** Idempotence (clé carte + révision) et révisions produites par Tamis. Redis en production. */
export interface MagasinIdempotence {
  /** Atomique : `SET NX` avec expiration en production. */
  reserver(cle: string, ttlMs: number): Promise<Reservation>;
  /** La clé est traitée pour de bon : plus aucune exécution pour cette version. */
  terminer(cle: string, cardId: number): Promise<void>;
  /** Rend la clé (exécution remise à plus tard). */
  liberer(cle: string): Promise<void>;
  /** Vrai si une version de la carte a déjà été triée. */
  carteTriee(cardId: number): Promise<boolean>;
  noterRevisionProduite(cardId: number, revision: number): Promise<void>;
  estRevisionProduite(cardId: number, revision: number): Promise<boolean>;
}

export interface Compteurs {
  /** Incrémente si la valeur reste sous le plafond (atomique : script Lua en production). */
  incrementerSiSous(cle: string, plafond: number): Promise<{ accepte: boolean; valeur: number }>;
  lire(cle: string): Promise<number>;
}

export type MotifAttente = "plafond" | "quota" | "indisponible";

export interface ElementFile {
  readonly cle: string;
  readonly delegationId: string;
  readonly evenement: EvenementCarte;
  readonly motif: MotifAttente;
  readonly ajouteLe: string;
  readonly tentatives: number;
}

export interface FileAttente {
  /** Ajoute ou met à jour l'élément de même clé (pas de doublon). */
  ajouter(element: ElementFile): Promise<void>;
  /** Éléments d'une délégation, du plus ancien au plus récent. */
  lister(delegationId: string, limite: number): Promise<ElementFile[]>;
  contient(cle: string): Promise<boolean>;
  retirer(cle: string): Promise<void>;
  taille(delegationId: string): Promise<number>;
}

export interface EtatDelegation {
  readonly delegationId: string;
  readonly proprietaireId: string;
  readonly listeId: number;
  /** Première fois que Tamis a vu cette délégation. */
  readonly premiereVue: string;
  /** Première fois que Tamis l'a vue avec des gestes délégués : début de la période d'essai. */
  readonly v2DepuisLe?: string;
  readonly suspendue?: { readonly motif: "quota"; readonly depuis: string };
  /** Jour local du dernier signalement de suspension (un par jour au plus). */
  readonly dernierSignalement?: string;
  /** Jour local du dernier résumé envoyé. */
  readonly dernierResume?: string;
  /**
   * Curseur du rattrapage horaire : dernière carte de la liste examinée (date de
   * création, puis id). Sans lui, des cartes exclues (créées à la main) ou déjà
   * triées en tête de liste occuperaient chaque lot et cacheraient les suivantes.
   */
  readonly rattrapage?: { readonly creeeLe: string; readonly id: number };
}

export interface EtatsDelegations {
  obtenir(delegationId: string): Promise<EtatDelegation | undefined>;
  parListe(listeId: number): Promise<EtatDelegation[]>;
  enregistrer(etat: EtatDelegation): Promise<void>;
}

export interface StockageTamis {
  readonly suggestions: MagasinSuggestions;
  readonly journal: JournalTris;
  readonly idempotence: MagasinIdempotence;
  readonly compteurs: Compteurs;
  readonly file: FileAttente;
  readonly delegations: EtatsDelegations;
  /** Purge des données plus anciennes que la date (conservation 90 jours). */
  purger(avant: Date): Promise<number>;
  /** Effacement d'un compte Orqea (`DELETE /users/:id/data`). */
  effacerUtilisateur(userId: string): Promise<void>;
}
