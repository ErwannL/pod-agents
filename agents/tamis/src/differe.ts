/**
 * Tamis branché sur l'exécuteur différé de la passerelle (`runDeferred` de `defineAgent`) :
 * `POST /agents/tamis/runs` avec `trigger: "event"` (une carte) ou `"schedule"` (lot horaire
 * d'une délégation).
 *
 * L'exécuteur a déjà, avant d'appeler Tamis : obtenu d'Orqea la délégation et son jeton, lu
 * l'identité avec ce jeton, écarté un événement hors des boards et de la liste délégués, vérifié
 * l'accès aux boards et résolu le modèle. Tamis prend de `DeferredRunInput` :
 * - le lecteur délégué (`orqea`) et les outils du déclencheur (`toolset`), qui appliquent la
 *   délégation (SEC-14) et arrêtent l'exécution sur un jeton refusé ;
 * - le modèle compté : quota IA du plan décompté au premier tour, arrêt propre s'il est refusé,
 *   plafond de jetons de toute l'exécution (SEC-16) ;
 * - le magasin de clés (`store`, Redis en production, partagé entre instances) : idempotence
 *   carte + révision, cartes triées, révisions produites par Tamis ;
 * - le signal d'arrêt et les plafonds, d'où le budget du lot horaire ;
 * - le prompt système de l'agent chargé, le journal et l'horloge.
 *
 * Ce que le socle ne fournit pas encore (voir `socle.ts`) vient de `ServicesDifferes` : stockage
 * persistant (suggestions, journal des tris, état des délégations, file, compteurs) et
 * notifications. Sans branchement, la mémoire du processus sert en test et en développement ;
 * en production, l'exécution échoue (`stockage_absent`) plutôt que de perdre des tris.
 */
import type { DeferredKeyStore, DeferredRunInput, DeferredRunOutcome, DeferredTrigger, Logger, RunLimits, UserContext } from "@pod/core";
import { tamis } from "@pod/tools";
import type { ConfigTamis } from "./config.ts";
import { CONFIG_TAMIS } from "./config.ts";
import { AGENT_ID } from "./delegation.ts";
import type { BudgetLot, ContexteTamis, IssueRun } from "./pipeline.ts";
import { nouvelIdParDefaut } from "./pipeline.ts";
import type { BilanLot } from "./runs.ts";
import { lotHoraire, traiterEvenement } from "./runs.ts";
import type { AiQuota, Notifier } from "./socle.ts";
import type { EtatsDelegations, MagasinIdempotence, StockageTamis } from "./stockage.ts";
import { stockagePourEnvironnement } from "./tamis.ts";

// ---------------------------------------------------------------------------
// Idempotence par le magasin de clés de l'exécuteur
// ---------------------------------------------------------------------------

/** Clé « une version de cette carte a été triée » (rattrapage horaire). */
function cleCarteTriee(cardId: number): string {
  return `carte:${cardId}`;
}

/** Clé « révision produite par Tamis » (pas de boucle). */
function cleRevisionProduite(cardId: number, revision: number): string {
  return `revision:${cardId}:${revision}`;
}

/**
 * Idempotence de Tamis sur le magasin de clés de l'exécuteur : réservation atomique de la clé
 * carte + révision (`claim`, toutes instances), clé faite gardée 400 jours (`complete`).
 * Complète la clé d'unicité du déclenchement (`idempotencyKey`, réservée par la route) : deux
 * déclenchements de clés différentes pour la même carte + révision ne trient qu'une fois.
 */
export function idempotenceDuMagasin(store: DeferredKeyStore): MagasinIdempotence {
  return {
    async reserver(cle, ttlMs) {
      if (await store.claim(cle, ttlMs)) return "reservee";
      return (await store.isDone(cle)) ? "deja_traitee" : "en_cours";
    },
    async terminer(cle, cardId) {
      await store.complete(cle);
      await store.complete(cleCarteTriee(cardId));
    },
    async liberer(cle) {
      // Une clé faite ne se rend jamais.
      if (!(await store.isDone(cle))) await store.release(cle);
    },
    carteTriee: (cardId) => store.isDone(cleCarteTriee(cardId)),
    noterRevisionProduite: (cardId, revision) => store.complete(cleRevisionProduite(cardId, revision)),
    estRevisionProduite: (cardId, revision) => store.isDone(cleRevisionProduite(cardId, revision)),
  };
}

// ---------------------------------------------------------------------------
// Quota, arrêt et budget de l'exécution
// ---------------------------------------------------------------------------

/**
 * Quota IA sous l'exécuteur différé. Le socle décompte le quota du plan au premier tour du modèle
 * et arrête l'exécution s'il est refusé : aucun appel au modèle n'est fait, le pipeline met la carte
 * en attente et suspend le tri (`ARRET_QUOTA`). Il reste à Tamis :
 * - pendant une suspension, un événement va dans la file sans essayer le modèle (pas d'alerte du
 *   socle à chaque carte) ;
 * - le lot horaire essaie toujours : sa première carte sonde le quota, et la reprise est signalée.
 * Le décompte est fait par le socle : `consume` n'a rien à faire.
 */
export function quotaDiffere(trigger: DeferredTrigger, delegations: EtatsDelegations): AiQuota {
  return {
    async check(ctx: UserContext) {
      if (trigger === "schedule" || !ctx.delegation) return tamis.ok(true as const);
      const etat = await delegations.obtenir(ctx.delegation.id);
      return etat?.suspendue ? tamis.fail("quota_exhausted" as const) : tamis.ok(true as const);
    },
    async consume() {},
  };
}

/**
 * Motif de l'arrêt imposé par l'exécuteur (`quota_exceeded`, `time_budget`, `token_budget`,
 * `delegation_revoked`, `agent_disabled`, `shutdown`), sinon `null`. La raison est un `DeferredAbort`
 * de la passerelle (non exporté) : lue par sa forme. Attendu du socle : un motif d'arrêt typé.
 */
export function motifArret(signal: AbortSignal): string | null {
  if (!signal.aborted) return null;
  const raison: unknown = signal.reason;
  if (typeof raison === "object" && raison !== null && "reason" in raison) {
    const motif = (raison as { reason: unknown }).reason;
    if (typeof motif === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(motif)) return motif;
  }
  return "arret";
}

/**
 * Budget du lot horaire dans les plafonds de l'exécution (SEC-16) : on ne commence une carte que
 * s'il reste le temps d'une carte (30 s et la marge) et de quoi payer ses jetons (réserve, ou deux
 * fois la carte la plus chère du lot). Temps réel : c'est celui du minuteur de l'exécuteur.
 */
export function budgetDuLot(
  limits: Pick<RunLimits, "maxDurationMs" | "maxTotalTokens">,
  config: Pick<ConfigTamis, "delaiSuggestionMs" | "margeMs" | "reserveJetonsCarte">,
  maintenant: () => number = Date.now,
): BudgetLot {
  const fin = maintenant() + limits.maxDurationMs;
  let jetons = 0;
  let carteMax = 0;
  return {
    peutContinuer() {
      if (fin - maintenant() < config.delaiSuggestionMs + config.margeMs) return false;
      return jetons + Math.max(config.reserveJetonsCarte, 2 * carteMax) <= limits.maxTotalTokens;
    },
    noter(usage) {
      const carte = usage.inputTokens + usage.outputTokens;
      jetons += carte;
      carteMax = Math.max(carteMax, carte);
    },
  };
}

// ---------------------------------------------------------------------------
// Services que le socle ne fournit pas encore
// ---------------------------------------------------------------------------

/** Ce que l'exécuteur ne donne pas encore à Tamis (attendu du socle, voir `socle.ts`). */
export interface ServicesDifferes {
  /** Stockage persistant de Tamis ; son idempotence est remplacée par le magasin de clés de l'exécuteur. */
  readonly stockage: StockageTamis;
  /** Notifications Orqea de l'utilisateur ; par défaut, journalisées sans être transmises. */
  readonly notifier?: Notifier;
  readonly config?: Partial<ConfigTamis>;
  readonly nouvelId?: (prefixe: string) => string;
}

let branches: ServicesDifferes | null = null;
let parDefaut: ServicesDifferes | null = null;

/**
 * Branche les services de Tamis pour les exécutions différées (au démarrage, à côté des routes de
 * Tamis, avec le même stockage) ; `null` revient au défaut, recréé à la prochaine exécution.
 */
export function brancherServicesDifferes(services: ServicesDifferes | null): void {
  branches = services;
  parDefaut = null;
}

function environnement(): "test" | "development" | "production" {
  const env = process.env["NODE_ENV"];
  return env === "production" ? "production" : env === "test" ? "test" : "development";
}

/** Services branchés, sinon la mémoire du processus (test, développement) ; lève en production. */
export function servicesDifferes(): ServicesDifferes {
  if (branches) return branches;
  parDefaut ??= { stockage: stockagePourEnvironnement(environnement()) };
  return parDefaut;
}

/** Faute de notifieur du socle : la notification est journalisée (sans contenu), pas transmise. */
export function notifierJournal(logger: Logger): Notifier {
  return {
    async notify(ctx, notification) {
      logger.warn("tamis.notification_non_transmise", {
        correlationId: ctx.correlationId,
        agent: AGENT_ID,
        userId: ctx.user.id,
        reason: notification.kind,
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Contexte et issue d'une exécution différée
// ---------------------------------------------------------------------------

/** Contexte du pipeline pour une exécution différée : services de `DeferredRunInput` d'abord. */
export function contexteDiffere(input: DeferredRunInput, services: ServicesDifferes): ContexteTamis {
  const config: ConfigTamis = { ...CONFIG_TAMIS, ...services.config };
  const s = services.stockage;
  const stockage: StockageTamis = {
    suggestions: s.suggestions,
    journal: s.journal,
    idempotence: idempotenceDuMagasin(input.store),
    compteurs: s.compteurs,
    file: s.file,
    delegations: s.delegations,
    purger: (avant) => s.purger(avant),
    effacerUtilisateur: (userId) => s.effacerUtilisateur(userId),
  };
  return {
    lecteur: () => input.orqea,
    outils: (_ctx, noms) => input.toolset(noms),
    resolveModel: async () => input.model,
    arret: () => motifArret(input.signal),
    ...(input.trigger === "schedule" ? { budget: budgetDuLot(input.limits, config) } : {}),
    quota: quotaDiffere(input.trigger, stockage.delegations),
    notifier: services.notifier ?? notifierJournal(input.logger),
    logger: input.logger,
    clock: { now: () => input.now() },
    stockage,
    systemPrompt: input.agent.systemPromptText,
    config,
    nouvelId: services.nouvelId ?? nouvelIdParDefaut,
  };
}

/**
 * Issue d'une carte pour l'exécuteur. Une carte en attente (plafond, quota) est prise en charge :
 * la file de Tamis la reprend au lot horaire. Un accès perdu ou un réglage invalide arrête la
 * délégation (`stopped` : Orqea arrête de déclencher Tamis et prévient l'utilisateur).
 */
export function issueDifferee(issue: IssueRun): DeferredRunOutcome {
  switch (issue.statut) {
    case "trie":
      return { status: "completed", reason: issue.issue };
    case "a_votre_attention":
      return { status: "completed", reason: "a_votre_attention" };
    case "ignore":
      return { status: "skipped", reason: issue.motif };
    case "en_attente":
      // Indisponibilité (Orqea, modèle) : signalée par une alerte ; la clé n'est pas rendue, la file s'en charge.
      return issue.motif === "indisponible"
        ? { status: "failed", reason: "en_file_indisponible", retryable: false }
        : { status: "completed", reason: `en_file_${issue.motif}` };
    case "refuse":
      switch (issue.motif) {
        case "delegation_revoquee":
          return { status: "stopped", reason: "delegation_revoked" };
        case "board_chiffre":
          return { status: "stopped", reason: "board_chiffre" };
        case "board_inaccessible":
          return { status: "stopped", reason: "board_access_lost" };
        case "delegation_invalide":
          return { status: "stopped", reason: "delegation_invalide" };
        case "carte_introuvable":
          return { status: "skipped", reason: "carte_introuvable" };
      }
  }
}

/** Issue d'un lot horaire pour l'exécuteur. */
export function bilanDiffere(bilan: BilanLot): DeferredRunOutcome {
  if (bilan.statut === "suspendu_quota") return { status: "completed", reason: "suspendu_quota" };
  if (bilan.statut === "termine") {
    // Arrêt imposé par l'exécuteur (temps, jetons, arrêt) : son motif l'emporte dans son rapport.
    if (bilan.coupe === "arret") return { status: "failed", reason: "lot_interrompu" };
    return { status: "completed", reason: bilan.coupe ? `lot_coupe_${bilan.coupe}` : "lot_termine" };
  }
  switch (bilan.motif) {
    case "delegation_invalide":
      return { status: "stopped", reason: "delegation_invalide" };
    case "board_chiffre":
      return { status: "stopped", reason: "board_chiffre" };
    case "unauthorized":
      return { status: "stopped", reason: "delegation_revoked" };
    case "unavailable":
      return { status: "failed", reason: "orqea_unavailable", retryable: true };
    default:
      return { status: "stopped", reason: "board_access_lost" };
  }
}

/**
 * `runDeferred` de Tamis : un événement trie une carte, le programme horaire fait le lot d'une
 * délégation (file d'attente, rattrapage, résumé quotidien).
 */
export async function executerTamisDiffere(input: DeferredRunInput): Promise<DeferredRunOutcome> {
  let services: ServicesDifferes;
  try {
    services = servicesDifferes();
  } catch {
    input.logger.error("tamis.stockage_absent", { agent: AGENT_ID, trigger: input.trigger });
    return { status: "failed", reason: "stockage_absent", retryable: true };
  }
  const t = contexteDiffere(input, services);
  if (input.trigger === "event") return issueDifferee(await traiterEvenement(t, input.ctx, input.event));
  return bilanDiffere(await lotHoraire(t, input.ctx));
}
