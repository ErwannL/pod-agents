// Purge automatique des conversations de plus de 90 jours (décidé). Tourne seule, sans personne :
// au démarrage puis toutes les 6 h. Plusieurs instances peuvent la lancer sans danger
// (suppressions idempotentes) ; un verrou partagé évite le travail en double.

import type { Logger } from "@pod/core";
import type { ConversationStore } from "./conversations/store.ts";
import type { SharedState } from "./state/sharedState.ts";

export const RETENTION_DAYS = 90;

export async function purgeOnce(store: ConversationStore, days: number, now: Date, logger: Logger): Promise<void> {
  const before = new Date(now.getTime() - days * 86_400_000);
  const { conversations, messages } = await store.purgeOlderThan(before);
  logger.info("retention.purge", { deleted: conversations, count: messages, limit: days });
}

export function startRetentionPurge(options: {
  store: ConversationStore;
  state: SharedState;
  logger: Logger;
  days?: number;
  intervalMs?: number;
}): () => void {
  const days = options.days ?? RETENTION_DAYS;
  const run = async () => {
    try {
      if (!(await options.state.setIfAbsent("lock:retention", "1", 3_600))) return;
      await purgeOnce(options.store, days, new Date(), options.logger);
    } catch (err) {
      options.logger.error("retention.failed", { errorName: err instanceof Error ? err.name : "unknown" });
    }
  };
  void run();
  const timer = setInterval(run, options.intervalMs ?? 6 * 3_600_000);
  timer.unref();
  return () => clearInterval(timer);
}
