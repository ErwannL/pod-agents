// Exécution différée d'un agent (`schedule`, `event`) : ce que l'exécuteur de la passerelle donne à un
// agent qui déclare son propre traitement (`runDeferred` dans `defineAgent`).
//
// L'exécuteur (gateway/src/deferred.ts) a déjà, avant d'appeler l'agent : obtenu d'Orqea la délégation
// et son jeton, construit le `UserContext` délégué, vérifié l'interrupteur, le périmètre de l'événement
// et l'accès aux boards. Il borne lui-même le temps et les jetons (SEC-16) et décompte le quota IA au
// premier appel du modèle. L'agent ne reçoit ni le jeton, ni le client Orqea : des outils du registre
// (qui appliquent la délégation, SEC-14), un lecteur GET et un modèle compté.

import type { LoadedAgent } from "./agent.ts";
import type { Trigger, UserContext } from "./context.ts";
import type { RunLimits } from "./limits.ts";
import type { LinkPolicy } from "./links.ts";
import type { Logger } from "./logger.ts";
import type { Effort, ModelProvider } from "./model/types.ts";
import type { OrqeaReader } from "./orqea/client.ts";
import type { AgentToolset } from "./toolset.ts";

export type DeferredTrigger = Exclude<Trigger, "chat">;

/**
 * Arrêt imposé par l'exécuteur (temps, jetons, quota, délégation révoquée, arrêt de la passerelle).
 * C'est la raison (`signal.reason`) du signal d'abandon remis à `runDeferred` : un traitement qui
 * l'attrape doit la relancer telle quelle, sans la transformer en échec de son cru.
 */
export class DeferredAbort extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`Exécution différée arrêtée (${reason}).`);
    this.name = "DeferredAbort";
    this.reason = reason;
  }
}

/** Vrai pour un arrêt imposé par l'exécuteur, même venu d'une autre copie du module. */
export function isDeferredAbort(err: unknown): err is DeferredAbort {
  return err instanceof DeferredAbort || (err instanceof Error && err.name === "DeferredAbort" && typeof (err as { reason?: unknown }).reason === "string");
}

export const DEFERRED_TRIGGERS: readonly DeferredTrigger[] = Object.freeze(["schedule", "event"]);

/** Faits typés de l'événement Orqea (`trigger: "event"`), validés par la passerelle ; jamais le contenu d'une carte. */
export interface DeferredEvent {
  readonly type: string;
  readonly boardId: string;
  readonly listId?: string;
  readonly cardId?: string;
  readonly revision?: number;
  readonly actor?: string;
  readonly source?: string;
}

/**
 * Clés d'unicité propres à l'agent, dans l'état partagé (Redis en production : toutes les instances les
 * voient). Préfixées par l'id de l'agent par l'exécuteur.
 */
export interface DeferredKeyStore {
  /** Réserve la clé de façon atomique pour `ttlMs` ; faux si elle est déjà réservée ou faite. */
  claim(key: string, ttlMs: number): Promise<boolean>;
  /** Marque la clé faite (gardée 400 jours). */
  complete(key: string): Promise<void>;
  /** Libère une réservation (nouvel essai possible). */
  release(key: string): Promise<void>;
  isDone(key: string): Promise<boolean>;
}

/** Ce que l'exécuteur donne à `runDeferred`. */
export interface DeferredRunInput {
  readonly runId: string;
  /** L'agent chargé (prompt système compris), pour relancer `runAgent` dans le traitement. */
  readonly agent: LoadedAgent;
  /** Contexte délégué, construit par la passerelle seule (`trigger`, `delegation`, identité du jeton délégué). */
  readonly ctx: UserContext;
  readonly trigger: DeferredTrigger;
  /** Événement d'un déclencheur `event`, `null` pour `schedule`. */
  readonly event: DeferredEvent | null;
  /** Clé d'unicité du déclenchement, fournie par Orqea. */
  readonly idempotencyKey: string;
  /**
   * Outils du registre pour ce déclencheur (`toolsFor(agent, trigger)`), ou le sous-ensemble nommé. Le
   * registre applique la délégation ; un appel après l'arrêt de l'exécution (temps, jetons) est refusé.
   */
  toolset(names?: readonly string[]): AgentToolset;
  /**
   * Lecteur GET des routes d'outils, sous le contexte délégué (ex. relire un board). Un jeton refusé
   * (ici ou par un outil) arrête l'exécution : `stopped delegation_revoked`.
   */
  readonly orqea: OrqeaReader;
  /** Modèle résolu, compté : le plafond de jetons vaut pour toute l'exécution, toutes sessions comprises. */
  readonly model: { readonly provider: ModelProvider; readonly model: string; readonly effort?: Effort };
  readonly linkPolicy: LinkPolicy;
  /** Plafonds de l'agent (SEC-16), déjà appliqués par l'exécuteur. */
  readonly limits: Readonly<RunLimits>;
  /** Annulé au plafond de temps ou de jetons, au refus du quota, ou à l'arrêt de la passerelle. */
  readonly signal: AbortSignal;
  readonly store: DeferredKeyStore;
  readonly logger: Logger;
  now(): Date;
}

/** Code court (journalisé) : jamais de contenu. */
export const DEFERRED_REASON = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Issue d'une exécution différée :
 * - `completed` : fait ;
 * - `skipped` : rien à faire (période déjà faite, événement sans objet) ;
 * - `stopped` : l'agent ne doit plus être déclenché pour cette délégation (accès perdu, réglage invalide) :
 *   l'exécuteur le signale à Orqea, qui arrête la programmation et prévient l'utilisateur ;
 * - `failed` : échec, signalé par une alerte ; `retryable` rend la clé du déclenchement à Orqea.
 */
export type DeferredRunOutcome =
  | { readonly status: "completed"; readonly reason?: string }
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "stopped"; readonly reason: string }
  | { readonly status: "failed"; readonly reason: string; readonly retryable?: boolean };

export type DeferredHandler = (input: DeferredRunInput) => Promise<DeferredRunOutcome>;
