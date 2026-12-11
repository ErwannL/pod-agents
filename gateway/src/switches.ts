// Interrupteur par agent (cahier : « un agent se coupe sans redéploiement »).
// L'état vit dans l'état partagé (toutes les instances le voient) ; il se règle par la route de
// service `PUT /admin/agents/:agentId/switch` (secret `POD_ADMIN_SECRET`), appelée par la console
// d'administration d'Orqea. `POD_DISABLED_AGENTS` donne l'état initial.

import type { SharedState } from "./state/sharedState.ts";

const CACHE_MS = 5_000;

export class AgentSwitchboard {
  private readonly state: SharedState;
  private readonly disabledByDefault: ReadonlySet<string>;
  private readonly cache = new Map<string, { enabled: boolean; at: number }>();
  private readonly now: () => number;

  constructor(state: SharedState, disabledByDefault: Iterable<string> = [], now: () => number = Date.now) {
    this.state = state;
    this.disabledByDefault = new Set(disabledByDefault);
    this.now = now;
  }

  async isEnabled(agentId: string): Promise<boolean> {
    const hit = this.cache.get(agentId);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.enabled;
    const stored = await this.state.get(`switch:${agentId}`);
    const enabled = stored === null ? !this.disabledByDefault.has(agentId) : stored === "on";
    this.cache.set(agentId, { enabled, at: this.now() });
    return enabled;
  }

  async set(agentId: string, enabled: boolean): Promise<void> {
    await this.state.set(`switch:${agentId}`, enabled ? "on" : "off");
    this.cache.set(agentId, { enabled, at: this.now() });
  }
}
