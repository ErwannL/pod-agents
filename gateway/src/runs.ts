// Flux en cours et annulation, partagés entre instances (cahier « Plusieurs instances »).
//
// - Au plus N flux simultanés par utilisateur (compteur partagé).
// - Un nouveau message dans une conversation annule l'exécution précédente de cette conversation,
//   quelle que soit l'instance qui la porte (canal `cancel`).
// - La fermeture de la connexion SSE annule l'exécution localement.

import type { SharedState } from "./state/sharedState.ts";

const CANCEL_CHANNEL = "cancel";
const SLOT_TTL_S = 15 * 60;

export class RunRegistry {
  private readonly state: SharedState;
  private readonly local = new Map<string, AbortController>();
  private unsubscribe: (() => Promise<void>) | null = null;

  constructor(state: SharedState) {
    this.state = state;
  }

  async start(): Promise<void> {
    this.unsubscribe = await this.state.subscribe(CANCEL_CHANNEL, (runId) => this.local.get(runId)?.abort());
  }

  async stop(): Promise<void> {
    for (const c of this.local.values()) c.abort();
    await this.unsubscribe?.();
  }

  /** Réserve un flux pour l'utilisateur ; faux s'il en a déjà `max` en cours. */
  async acquireSlot(userId: string, max: number): Promise<boolean> {
    const key = `streams:${userId}`;
    const n = await this.state.incr(key, SLOT_TTL_S);
    if (n > max) {
      await this.state.decr(key);
      return false;
    }
    return true;
  }

  async releaseSlot(userId: string): Promise<void> {
    await this.state.decr(`streams:${userId}`);
  }

  /** Enregistre une exécution ; annule la précédente de la même conversation (toutes instances). */
  async register(conversationId: string, runId: string, controller: AbortController): Promise<void> {
    this.local.set(runId, controller);
    const key = `conv-run:${conversationId}`;
    const previous = await this.state.get(key);
    await this.state.set(key, runId, SLOT_TTL_S);
    if (previous && previous !== runId) await this.state.publish(CANCEL_CHANNEL, previous);
  }

  async unregister(conversationId: string, runId: string): Promise<void> {
    this.local.delete(runId);
    const key = `conv-run:${conversationId}`;
    if ((await this.state.get(key)) === runId) await this.state.del(key);
  }
}
