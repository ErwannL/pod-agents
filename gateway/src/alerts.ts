// Point d'alerte de la passerelle (cahier « Mode de construction » : alerte, incident Vigie, quand un
// agent échoue ou épuise son quota).
//
// Le socle n'avait pas de point d'alerte : `AlertSink` est l'interface injectable. Une alerte ne porte
// que des codes et des identifiants techniques (agent, déclencheur, exécution, corrélation) : jamais le
// contenu d'une carte, d'un message, ni un jeton, ni l'identité de l'utilisateur.
//
// Par défaut (`LogAlertSink`), l'alerte est une ligne de log `alert.raised` de niveau `error`, que le
// collecteur de logs transforme en incident. Un envoi direct à Vigie est une autre implémentation de
// `AlertSink`, à brancher dans `main.ts` (son adresse et son format ne sont pas connus du Pod).

import type { Logger, Trigger } from "@pod/core";

export type AlertKind = "deferred_run_failed" | "deferred_quota_exhausted";

export interface PodAlert {
  readonly kind: AlertKind;
  readonly agentId: string;
  readonly trigger: Trigger;
  readonly runId: string;
  readonly correlationId: string;
  /** Code court de la cause (`orqea_unavailable`, `time_budget`…), jamais du contenu. */
  readonly reason: string;
  /** L'exécution peut être rejouée par Orqea avec la même clé. */
  readonly retryable: boolean;
}

export interface AlertSink {
  raise(alert: PodAlert): void | Promise<void>;
}

/** Alerte écrite dans les logs JSON (`alert.raised`, niveau `error`). */
export class LogAlertSink implements AlertSink {
  private readonly logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  raise(alert: PodAlert): void {
    this.logger.error("alert.raised", {
      code: alert.kind,
      agent: alert.agentId,
      trigger: alert.trigger,
      runId: alert.runId,
      correlationId: alert.correlationId,
      reason: alert.reason,
      retryable: alert.retryable,
    });
  }
}
