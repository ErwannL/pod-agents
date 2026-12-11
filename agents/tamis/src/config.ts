/** Réglages de Tamis. Les valeurs par défaut viennent du cahier (`docs/agents/tamis.md`). */
export interface ConfigTamis {
  /** Itérations du modèle par carte (cahier : 3 au maximum). */
  readonly maxIterations: number;
  /** Suggestion visible moins de 30 s après l'arrivée de la carte. */
  readonly delaiSuggestionMs: number;
  /** Marge gardée sur ce délai pour enregistrer le résultat. */
  readonly margeMs: number;
  /** Plafond de cartes triées par board et par jour ; au-delà, file d'attente. */
  readonly plafondJournalier: number;
  /** Fenêtre d'annulation d'un tri appliqué. */
  readonly annulationJours: number;
  /** Période d'essai (dry run) d'une délégation V2. */
  readonly essaiJours: number;
  /** Candidats doublons remis au modèle. */
  readonly candidatsDoublonsMax: number;
  /** Longueur maximale de la description remise au modèle (coût borné, SEC-16). */
  readonly descriptionMax: number;
  /**
   * Jetons de sortie maximum par appel au modèle (SEC-16). Le raisonnement des
   * modèles récents compte dans ce plafond : l'appel d'outil seul tient en
   * ~200 jetons, la marge sert à ne pas couper un raisonnement court.
   */
  readonly maxTokensSortie: number;
  /** Appels d'outils traités au plus par tour du modèle (les suivants sont refusés). */
  readonly appelsParTour: number;
  /** Délai d'un appel d'outil, lectures et écritures d'Orqea comprises. */
  readonly delaiOutilMs: number;
  /** Tentatives avant de laisser une carte « à votre attention ». */
  readonly tentativesMax: number;
  /** Cartes traitées au plus par lot horaire et par délégation. */
  readonly lotTaille: number;
  /**
   * Durée d'une exécution différée (plafond `maxDurationMs` de l'agent, SEC-16). L'exécuteur
   * l'applique à toute l'exécution : un lot horaire trie plusieurs cartes dedans, chacune
   * reste bornée à `delaiSuggestionMs`.
   */
  readonly dureeExecutionMs: number;
  /** Jetons d'une exécution différée (plafond `maxTotalTokens`), toutes cartes du lot comprises. */
  readonly jetonsExecution: number;
  /** Jetons gardés en réserve pour une carte de plus dans un lot (au moins). */
  readonly reserveJetonsCarte: number;
  /** Heure locale à partir de laquelle le résumé de la veille est envoyé. */
  readonly heureResume: number;
  /** Conservation des données du Pod (cahier commun : 90 jours). */
  readonly retentionJours: number;
  /** Durée du verrou d'idempotence pendant une exécution. */
  readonly verrouMs: number;
  /** Fuseau par défaut pour le plafond journalier et le résumé. */
  readonly fuseauParDefaut: string;
}

export const CONFIG_TAMIS: ConfigTamis = Object.freeze({
  maxIterations: 3,
  delaiSuggestionMs: 30_000,
  margeMs: 3_000,
  plafondJournalier: 200,
  annulationJours: 7,
  essaiJours: 7,
  candidatsDoublonsMax: 8,
  descriptionMax: 4_000,
  maxTokensSortie: 4_096,
  appelsParTour: 4,
  delaiOutilMs: 8_000,
  tentativesMax: 3,
  lotTaille: 50,
  dureeExecutionMs: 300_000,
  jetonsExecution: 400_000,
  reserveJetonsCarte: 20_000,
  heureResume: 8,
  retentionJours: 90,
  verrouMs: 120_000,
  fuseauParDefaut: "Europe/Paris",
});

const JOUR_MS = 86_400_000;

export function ajouterJours(date: Date, jours: number): Date {
  return new Date(date.getTime() + jours * JOUR_MS);
}

/** Jour local au format AAAA-MM-JJ. */
export function jourLocal(date: Date, fuseau: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: fuseau,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function heureLocale(date: Date, fuseau: string): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: fuseau, hour: "2-digit", hourCycle: "h23" }).format(date),
  );
}

export function veille(date: Date, fuseau: string): string {
  return jourLocal(new Date(date.getTime() - JOUR_MS), fuseau);
}
