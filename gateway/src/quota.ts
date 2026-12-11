// Quotas (cahier « Quotas » et SEC-16) :
// 1. Plafond du Pod par agent, par utilisateur et par jour (`dailyLimit` de l'agent, état partagé).
// 2. Quota IA du plan d'Orqea (`requireAiExecution`), décompté par Orqea ; un refus est relayé
//    avec un message clair et le lien vers les offres.

import { OrqeaError, systemMessage, type OrqeaClient, type UserContext } from "@pod/core";
import type { SharedState } from "./state/sharedState.ts";

export type QuotaDecision = { ok: true } | { ok: false; code: "AI_QUOTA_EXCEEDED"; message: string; upgradeUrl: string | null };

export interface PlanQuota {
  /** Décompte une exécution sur le quota IA du plan. Lève OrqeaError si Orqea ne répond pas. */
  consume(ctx: UserContext, agentId: string): Promise<QuotaDecision>;
}

/** Orqea décompte (`POST /api/pod/ai-executions`, route à créer, voir ORQEA_ROUTES). */
export class OrqeaPlanQuota implements PlanQuota {
  private readonly orqea: OrqeaClient;
  private readonly defaultUpgradeUrl: string | null;

  constructor(orqea: OrqeaClient, defaultUpgradeUrl: string | null) {
    this.orqea = orqea;
    this.defaultUpgradeUrl = defaultUpgradeUrl;
  }

  async consume(ctx: UserContext, agentId: string): Promise<QuotaDecision> {
    try {
      await this.orqea.request(ctx, "consumeAiExecution", {}, { body: { agent: agentId, trigger: ctx.trigger } });
      return { ok: true };
    } catch (err) {
      if (err instanceof OrqeaError && err.code === "quota_exceeded") {
        return {
          ok: false,
          code: "AI_QUOTA_EXCEEDED",
          message: systemMessage("quota_exceeded", ctx.user.locale),
          upgradeUrl: err.upgradeUrl ?? this.defaultUpgradeUrl,
        };
      }
      throw err;
    }
  }
}

/** Sans décompte (développement, tests) : `POD_PLAN_QUOTA=off`. Jamais en production. */
export class UnlimitedPlanQuota implements PlanQuota {
  async consume(): Promise<QuotaDecision> {
    return { ok: true };
  }
}

export class AgentDailyCap {
  private readonly state: SharedState;
  private readonly now: () => Date;

  constructor(state: SharedState, now: () => Date = () => new Date()) {
    this.state = state;
    this.now = now;
  }

  private key(agentId: string, userId: string): string {
    return `daily:${agentId}:${userId}:${this.now().toISOString().slice(0, 10)}`;
  }

  /** Réserve un message ; faux si le plafond du jour est atteint (rien n'est alors décompté). */
  async take(agentId: string, userId: string, limit: number): Promise<boolean> {
    const key = this.key(agentId, userId);
    const n = await this.state.incr(key, 2 * 86_400);
    if (n > limit) {
      await this.state.decr(key);
      return false;
    }
    return true;
  }

  /** Rend un message réservé (refus du quota du plan après réservation). */
  async giveBack(agentId: string, userId: string): Promise<void> {
    await this.state.decr(this.key(agentId, userId));
  }
}
