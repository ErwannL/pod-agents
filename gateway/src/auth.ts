// Authentification par jeton `pod` (SEC-01, SEC-11).
//
// Le jeton est validé par `GET /api/me` d'Orqea ; l'identité est gardée en cache 60 s AU PLUS,
// indexée par l'empreinte SHA-256 du jeton (le jeton lui-même n'est ni stocké ni journalisé).
// Un jeton révoqué est refusé par Orqea à chaque appel d'outil même pendant ces 60 s, et la
// passerelle l'oublie aussitôt (`forget`).

import { createHash, timingSafeEqual } from "node:crypto";
import { OrqeaError, type OrqeaClient } from "@pod/core";

export interface Identity {
  id: string;
  name: string | null;
  locale: string | null;
  timeZone: string | null;
  plan: string | null;
}

export const MAX_IDENTITY_CACHE_MS = 60_000;
const MAX_ENTRIES = 10_000;

export class PodAuthenticator {
  private readonly cache = new Map<string, { identity: Identity; expiresAt: number }>();
  private readonly orqea: OrqeaClient;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(orqea: OrqeaClient, options: { ttlMs?: number; now?: () => number } = {}) {
    this.orqea = orqea;
    this.ttlMs = Math.min(options.ttlMs ?? MAX_IDENTITY_CACHE_MS, MAX_IDENTITY_CACHE_MS);
    this.now = options.now ?? Date.now;
  }

  /** Identité du porteur du jeton, ou OrqeaError (401 / 403 TOKEN_SCOPE / indisponible). */
  async identify(token: string, correlationId: string): Promise<Identity> {
    const key = digest(token);
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > this.now()) return hit.identity;
    this.cache.delete(key);
    const body = await this.orqea.identify(token, correlationId);
    const identity = parseIdentity(body);
    if (!identity) throw new OrqeaError("unauthorized", 401, "UNAUTHORIZED");
    if (this.cache.size >= MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { identity, expiresAt: this.now() + this.ttlMs });
    return identity;
  }

  /** Oublie un jeton (révoqué en cours d'exécution). */
  forget(token: string): void {
    this.cache.delete(digest(token));
  }
}

/** Forme attendue de `GET /api/me` (à confirmer) : `{ id, username|name, locale|language, timeZone|timezone, plan }`. */
export function parseIdentity(body: unknown): Identity | null {
  const root = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const raw = root && root.user && typeof root.user === "object" ? (root.user as Record<string, unknown>) : root;
  if (!raw) return null;
  const id = raw.id ?? raw.sub;
  if ((typeof id !== "string" && typeof id !== "number") || !/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) return null;
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const name = s(raw.username) ?? s(raw.name);
  const plan = s(raw.plan) ?? (raw.plan && typeof raw.plan === "object" ? s((raw.plan as Record<string, unknown>).key) : null);
  return {
    id: String(id),
    name: name && !name.includes("@") ? name : null,
    locale: s(raw.locale) ?? s(raw.language) ?? s(raw.lang),
    timeZone: s(raw.timeZone) ?? s(raw.timezone) ?? s(raw.time_zone),
    plan,
  };
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{8,4096})$/.exec(header.trim());
  return m ? m[1]! : null;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Comparaison à temps constant d'un secret de service (≥ 32 caractères, sinon refusé). */
export function secretMatches(presented: string | null, expected: string | undefined): boolean {
  if (!presented || !expected || expected.length < 32) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
