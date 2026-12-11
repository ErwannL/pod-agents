// État partagé entre instances de la passerelle (quotas, flux en cours, annulation, interrupteurs).
// En production : Redis (`RedisSharedState`). En test ou en instance unique : mémoire.
// Les clés ne contiennent jamais de jeton ni de contenu ; seulement des ids et des compteurs.

export interface SharedState {
  /** Incrémente (crée à 1 avec une durée de vie si la clé n'existe pas). */
  incr(key: string, ttlSeconds: number): Promise<number>;
  decr(key: string): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  /** Pose la valeur si la clé est absente ; vrai si posée (idempotence). */
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Supprime toutes les clés qui commencent par `prefix` (effacement d'un compte) ; renvoie leur nombre. */
  delByPrefix(prefix: string): Promise<number>;
  publish(channel: string, message: string): Promise<void>;
  /** Abonnement ; renvoie la fonction de désabonnement. */
  subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

interface Entry {
  value: string;
  expiresAt: number | null;
}

/** Implémentation mémoire : tests, développement, instance unique. */
export class MemorySharedState implements SharedState {
  private readonly data = new Map<string, Entry>();
  private readonly channels = new Map<string, Set<(m: string) => void>>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private read(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e && e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const e = this.read(key);
    const next = (e ? Number(e.value) : 0) + 1;
    this.data.set(key, { value: String(next), expiresAt: e ? e.expiresAt : this.now() + ttlSeconds * 1000 });
    return next;
  }

  async decr(key: string): Promise<number> {
    const e = this.read(key);
    const next = (e ? Number(e.value) : 0) - 1;
    this.data.set(key, { value: String(next), expiresAt: e ? e.expiresAt : null });
    return next;
  }

  async get(key: string): Promise<string | null> {
    return this.read(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.data.set(key, { value, expiresAt: ttlSeconds ? this.now() + ttlSeconds * 1000 : null });
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.read(key)) return false;
    await this.set(key, value, ttlSeconds);
    return true;
  }

  async del(key: string): Promise<void> {
    this.data.delete(key);
  }

  async delByPrefix(prefix: string): Promise<number> {
    if (!prefix) throw new Error("Préfixe vide refusé.");
    let deleted = 0;
    for (const key of [...this.data.keys()]) {
      if (key.startsWith(prefix) && this.read(key)) {
        this.data.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  async publish(channel: string, message: string): Promise<void> {
    for (const handler of this.channels.get(channel) ?? []) queueMicrotask(() => handler(message));
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>> {
    const set = this.channels.get(channel) ?? new Set();
    set.add(handler);
    this.channels.set(channel, set);
    return async () => {
      set.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.channels.clear();
  }
}
