/**
 * Bornes de Maestro V1. Celles de `POST /api/cards/bulk` et des règles viennent d'Orqea
 * (`GET /api`, `GET /api/rules/catalog`) ; les autres viennent du cahier de Maestro.
 */
export const LIMITS = {
  /** Opérations (lignes) au plus par plan : cahier de Maestro. */
  maxOperations: 50,
  /** Cartes créées au plus par plan (« 20 cartes au plus par découpage ») : cahier de Maestro. */
  maxCreations: 20,
  /** Changements au plus sur une même carte : une ligne doit tenir dans un seul appel bulk. */
  maxChangesPerCard: 20,
  /** `POST /api/cards/bulk` : 1..200 cartes par appel. */
  bulkMaxCards: 200,
  /** `POST /api/cards/bulk` : 1..20 opérations par appel. */
  bulkMaxOperations: 20,
  /** Éléments au plus par page renvoyée au modèle (garde-fou de taille, comme Kéa). */
  pageSize: 50,
  /** Cartes lues au plus pour valider un plan et chiffrer l'avant/après. */
  snapshotMaxCards: 1000,
  /**
   * Durée de vie d'une proposition non appliquée (ms) : passé `expiresAt`, le front ne l'exécute
   * plus (SEC-08). Alignée sur `DEFAULT_PROPOSAL_TTL_MS` de `@pod/proposals` (vérifié par un test).
   */
  proposalTtlMs: 15 * 60_000,
  /** Fenêtre d'annulation d'un plan appliqué (secondes) : cahier de Maestro. */
  undoWindowSeconds: 600,
  /** Horizon par défaut des « échéances proches » (jours). */
  dueSoonDays: 7,
  /** Longueurs maximales des textes produits par le modèle. */
  maxTitleLength: 255,
  maxDescriptionLength: 5000,
  maxReasonLength: 280,
  maxChecklistItemLength: 255,
  maxSummaryLength: 1000,
} as const;
