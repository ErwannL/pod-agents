// Client de l'API Orqea (SEC-02, SEC-03, SEC-05, SEC-11).
//
// - Chaque appel porte le jeton `pod` du contexte, lu dans la WeakMap privée (jamais un paramètre).
// - Seules les routes du catalogue `ORQEA_ROUTES` sont appelables ; les outils ne reçoivent qu'un
//   lecteur GET (`OrqeaReader`) limité aux routes `tool: true`, plus, s'ils le déclarent, un écrivain
//   limité à la copie de travail d'un run (`workspaceWrite`) ou, sous délégation, aux routes
//   `delegatedWrite`.
// - Délais bornés sur chaque appel, aucune redirection suivie, taille de réponse plafonnée.
// - Aucune base de données, aucun cache de données (fraîcheur : chaque question relit Orqea).
// - Un 403 qui n'est pas TOKEN_SCOPE devient `not_found` (SEC-05).

import { tokenOf, type UserContext } from "../context.ts";
import { OrqeaError } from "../errors.ts";
import { nullLogger, type Logger } from "../logger.ts";
import { ORQEA_ROUTES, type OrqeaRoute, type OrqeaRouteKey, type ToolRouteKey } from "./routes.ts";

export type QueryValue = string | number | boolean | undefined | null;
export type RouteParams = Record<string, QueryValue>;

export interface OrqeaClientOptions {
  /** URL interne du backend Orqea, ex. `http://backend:3000` (réseau Docker interne). */
  baseUrl: string;
  /** Délai maximal d'un appel, 8 s par défaut. */
  timeoutMs?: number;
  /** Taille maximale d'une réponse, 2 Mo par défaut. */
  maxBodyBytes?: number;
  fetch?: typeof fetch;
  logger?: Logger;
}

export interface RequestOptions {
  signal?: AbortSignal;
  body?: unknown;
}

/** Lecteur GET donné aux outils : pas de jeton visible, pas d'écriture, pas de route libre. */
export interface OrqeaReader {
  get<T = unknown>(route: ToolRouteKey, params?: RouteParams): Promise<T>;
}

/**
 * Écrivain donné aux seuls outils de niveau `delegated`, après vérification de la délégation par le
 * registre : POST sur les routes marquées `delegatedWrite: true`, rien d'autre.
 */
export interface OrqeaWriter {
  post<T = unknown>(route: OrqeaRouteKey, params: RouteParams, body: Record<string, unknown>): Promise<T>;
}

const PATH_PARAM = /^[A-Za-z0-9_-]{1,64}$/;

export class OrqeaClient {
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger: Logger;

  constructor(options: OrqeaClientOptions) {
    const url = new URL(options.baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("ORQEA_API_URL doit être en http(s).");
    }
    this.baseUrl = url.origin + url.pathname.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.maxBodyBytes = options.maxBodyBytes ?? 2_000_000;
    this.fetchImpl = options.fetch ?? fetch;
    this.logger = options.logger ?? nullLogger;
  }

  /** Lecteur réservé aux outils : routes `tool: true` en GET seulement. */
  reader(ctx: UserContext, signal?: AbortSignal): OrqeaReader {
    return {
      get: <T>(key: ToolRouteKey, params?: RouteParams) => {
        const r = ORQEA_ROUTES[key];
        if (!r.tool || r.method !== "GET") {
          throw new Error(`Route ${key} non lisible par un outil.`);
        }
        return this.request<T>(ctx, key, params, { signal });
      },
    };
  }

  /** Écrivain réservé aux outils `delegated` : routes `delegatedWrite: true` en POST seulement. */
  writer(ctx: UserContext, signal?: AbortSignal): OrqeaWriter {
    if (ctx.trigger === "chat" || ctx.delegation === null) {
      throw new Error("Écriture sans confirmation hors délégation (SEC-08, SEC-14).");
    }
    return {
      post: <T>(key: OrqeaRouteKey, params: RouteParams, body: Record<string, unknown>) => {
        const r = ORQEA_ROUTES[key] as OrqeaRoute | undefined;
        if (!r || r.delegatedWrite !== true || r.method !== "POST" || r.tool) {
          throw new Error(`Route ${String(key)} non inscriptible par un outil délégué.`);
        }
        return this.request<T>(ctx, key, params, { signal, body });
      },
    };
  }

  /**
   * Écrivain de la copie de travail d'un run (routes `workspaceWrite: true`, POST seulement), donné
   * aux seuls outils qui le déclarent. Il ne touche que la copie jetable tenue par Orqea : en
   * conversation comme en différé, rien n'en sort sans proposition confirmée ni délégation.
   */
  workspaceWriter(ctx: UserContext, signal?: AbortSignal): OrqeaWriter {
    return {
      post: <T>(key: OrqeaRouteKey, params: RouteParams, body: Record<string, unknown>) => {
        const r = ORQEA_ROUTES[key] as OrqeaRoute | undefined;
        if (!r || r.workspaceWrite !== true || r.method !== "POST" || r.tool || r.delegatedWrite === true) {
          throw new Error(`Route ${String(key)} hors de la copie de travail d'un run.`);
        }
        return this.request<T>(ctx, key, params, { signal, body });
      },
    };
  }

  async request<T = unknown>(
    ctx: UserContext,
    key: OrqeaRouteKey,
    params: RouteParams = {},
    options: RequestOptions = {},
  ): Promise<T> {
    if ((ORQEA_ROUTES[key] as OrqeaRoute | undefined)?.service === true) {
      throw new Error(`Route de service ${String(key)} : jamais avec un jeton d'utilisateur.`);
    }
    return this.send<T>(tokenOf(ctx), ctx.correlationId, key, params, options);
  }

  /**
   * Appel de service de la passerelle (exécuteur différé) : routes `service: true` seulement, avec le
   * secret du Pod auprès d'Orqea, jamais un jeton d'utilisateur. Sert à obtenir une délégation et son
   * jeton, ou à signaler l'arrêt d'une délégation.
   */
  async serviceRequest<T = unknown>(
    secret: string,
    correlationId: string,
    key: OrqeaRouteKey,
    params: RouteParams = {},
    options: RequestOptions = {},
  ): Promise<T> {
    const r = ORQEA_ROUTES[key] as OrqeaRoute | undefined;
    if (!r || r.service !== true) throw new Error(`Route ${String(key)} : pas une route de service.`);
    if (typeof secret !== "string" || secret.length < 32 || /\s/.test(secret)) throw new Error("Secret de service invalide.");
    return this.send<T>(secret, correlationId, key, params, options);
  }

  /**
   * Identité du porteur d'un jeton (`GET /api/user/me`, route `me`). Réservé à la passerelle, AVANT que le contexte
   * existe : c'est la seule méthode qui prend un jeton en argument, et elle n'appelle que `me`.
   */
  async identify(token: string, correlationId: string, signal?: AbortSignal): Promise<unknown> {
    return this.send(token, correlationId, "me", {}, { signal });
  }

  private async send<T>(
    token: string,
    correlationId: string,
    key: OrqeaRouteKey,
    params: RouteParams,
    options: RequestOptions,
  ): Promise<T> {
    const r = ORQEA_ROUTES[key];
    if (!r) throw new Error(`Route Orqea inconnue : ${String(key)}`);
    const url = this.buildUrl(key, params);
    const started = Date.now();
    const signals = [AbortSignal.timeout(this.timeoutMs)];
    if (options.signal) signals.push(options.signal);
    const log = this.logger.child({ correlationId, route: key, method: r.method });

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: r.method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          "x-correlation-id": correlationId,
          ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        redirect: "error",
        signal: AbortSignal.any(signals),
      });
    } catch (err) {
      const aborted = options.signal?.aborted === true;
      log.warn("orqea.call", {
        outcome: aborted ? "aborted" : "unavailable",
        durationMs: Date.now() - started,
        errorName: err instanceof Error ? err.name : "unknown",
      });
      if (aborted) throw err;
      throw new OrqeaError("unavailable", 0);
    }

    const text = await readCapped(res, this.maxBodyBytes).catch(() => null);
    const durationMs = Date.now() - started;
    if (text === null) {
      log.warn("orqea.call", { status: res.status, outcome: "bad_response", durationMs });
      throw new OrqeaError("bad_response", res.status);
    }
    const body = parseJson(text);

    if (res.ok) {
      log.debug("orqea.call", { status: res.status, outcome: "ok", durationMs });
      if (res.status === 204 || text.length === 0) return undefined as T;
      if (body === undefined) throw new OrqeaError("bad_response", res.status);
      return body as T;
    }

    const orqeaCode = errorCode(body);
    const error = mapError(res.status, orqeaCode, body);
    log.info("orqea.call", { status: res.status, code: error.code, outcome: "error", durationMs });
    throw error;
  }

  private buildUrl(key: OrqeaRouteKey, params: RouteParams): string {
    const r = ORQEA_ROUTES[key];
    const used = new Set<string>();
    const path = r.path.replace(/:([A-Za-z]+)/g, (_m, name: string) => {
      const value = params[name];
      if (value === undefined || value === null || !PATH_PARAM.test(String(value))) {
        throw new OrqeaError("invalid_request", 0, "BAD_PATH");
      }
      used.add(name);
      return encodeURIComponent(String(value));
    });
    const url = new URL(this.baseUrl + path);
    for (const [name, value] of Object.entries(params)) {
      if (used.has(name) || value === undefined || value === null) continue;
      if (!r.query.includes(name)) {
        throw new Error(`Paramètre « ${name} » non admis par la route ${key}.`);
      }
      url.searchParams.set(name, String(value));
    }
    return url.toString();
  }
}

function mapError(status: number, orqeaCode: string | null, body: unknown): OrqeaError {
  const upgradeUrl =
    body && typeof body === "object" && typeof (body as Record<string, unknown>).upgradeUrl === "string"
      ? ((body as Record<string, unknown>).upgradeUrl as string)
      : null;
  if (status === 401) {
    return new OrqeaError(orqeaCode === "TOKEN_REVOKED" ? "token_revoked" : "unauthorized", status, orqeaCode);
  }
  if (status === 410) return new OrqeaError("unauthorized", status, orqeaCode ?? "ACCOUNT_ERASED");
  if (status === 403) {
    // SEC-05 : seul un refus de PORTÉE remonte comme tel ; tout autre 403 vaut « introuvable ».
    return orqeaCode === "TOKEN_SCOPE"
      ? new OrqeaError("token_scope", status, orqeaCode)
      : new OrqeaError("not_found", 404, null);
  }
  if (status === 404) return new OrqeaError("not_found", status, orqeaCode);
  if (status === 402 || (status === 429 && orqeaCode !== null && /QUOTA|PLAN_LIMIT/.test(orqeaCode))) {
    return new OrqeaError("quota_exceeded", status, orqeaCode, upgradeUrl);
  }
  if (status === 429) return new OrqeaError("rate_limited", status, orqeaCode);
  if (status === 400 || status === 422) return new OrqeaError("invalid_request", status, orqeaCode);
  return new OrqeaError("unavailable", status, orqeaCode);
}

function errorCode(body: unknown): string | null {
  if (body && typeof body === "object") {
    const code = (body as Record<string, unknown>).code;
    if (typeof code === "string" && /^[A-Z_]{2,64}$/.test(code)) return code;
  }
  return null;
}

function parseJson(text: string): unknown {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error("réponse trop grosse");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
