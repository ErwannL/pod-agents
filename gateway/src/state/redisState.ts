// État partagé sur Redis (plusieurs instances de la passerelle : cahier « Plusieurs instances »).

import { Redis } from "ioredis";
import type { SharedState } from "./sharedState.ts";

export class RedisSharedState implements SharedState {
  private readonly redis: Redis;
  private subscriber: Redis | null = null;
  private readonly handlers = new Map<string, Set<(m: string) => void>>();
  private readonly prefix: string;

  constructor(url: string, prefix = "pod:") {
    this.redis = new Redis(url, { maxRetriesPerRequest: 2 });
    this.prefix = prefix;
  }

  private k(key: string): string {
    return this.prefix + key;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const [[, value]] = (await this.redis
      .multi()
      .incr(this.k(key))
      .expire(this.k(key), ttlSeconds, "NX")
      .exec()) as [[Error | null, number], [Error | null, number]];
    return value;
  }

  async decr(key: string): Promise<number> {
    return this.redis.decr(this.k(key));
  }

  async get(key: string): Promise<string | null> {
    return this.redis.get(this.k(key));
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) await this.redis.set(this.k(key), value, "EX", ttlSeconds);
    else await this.redis.set(this.k(key), value);
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await this.redis.set(this.k(key), value, "EX", ttlSeconds, "NX")) === "OK";
  }

  async del(key: string): Promise<void> {
    await this.redis.del(this.k(key));
  }

  async delByPrefix(prefix: string): Promise<number> {
    if (!prefix) throw new Error("Préfixe vide refusé.");
    // Les jokers de MATCH sont échappés : le préfixe est pris à la lettre.
    const pattern = `${this.k(prefix).replace(/[\\*?[\]]/g, "\\$&")}*`;
    let cursor = "0";
    let deleted = 0;
    do {
      const [next, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
      cursor = next;
      if (keys.length > 0) deleted += await this.redis.unlink(...keys);
    } while (cursor !== "0");
    return deleted;
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.redis.publish(this.k(channel), message);
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>> {
    if (!this.subscriber) {
      this.subscriber = this.redis.duplicate();
      this.subscriber.on("message", (ch: string, message: string) => {
        for (const h of this.handlers.get(ch) ?? []) h(message);
      });
    }
    const full = this.k(channel);
    let set = this.handlers.get(full);
    if (!set) {
      set = new Set();
      this.handlers.set(full, set);
      await this.subscriber.subscribe(full);
    }
    set.add(handler);
    return async () => {
      set.delete(handler);
      if (set.size === 0) {
        this.handlers.delete(full);
        await this.subscriber?.unsubscribe(full);
      }
    };
  }

  async close(): Promise<void> {
    await this.subscriber?.quit().catch(() => {});
    await this.redis.quit().catch(() => {});
  }
}
