// Erreurs typées du socle. Les messages ne contiennent jamais de contenu Orqea ni de secret.

/** Codes renvoyés par le client Orqea, à la forme `{ code }` d'Orqea. */
export type OrqeaErrorCode =
  | "not_found" // 404, et tout 403 qui n'est pas TOKEN_SCOPE (SEC-05 : jamais `forbidden`)
  | "unauthorized" // 401 UNAUTHORIZED, 410 ACCOUNT_ERASED
  | "token_revoked" // 401 TOKEN_REVOKED
  | "token_scope" // 403 TOKEN_SCOPE : jeton d'une autre portée que `pod`
  | "quota_exceeded" // 402 / 429 quota IA du plan
  | "rate_limited" // 429 sans code de quota
  | "invalid_request" // 400 / 422
  | "unavailable" // 5xx, délai dépassé, réseau
  | "bad_response"; // réponse illisible ou trop grosse

export class OrqeaError extends Error {
  readonly code: OrqeaErrorCode;
  readonly status: number;
  readonly orqeaCode: string | null;
  readonly upgradeUrl: string | null;

  constructor(code: OrqeaErrorCode, status: number, orqeaCode: string | null = null, upgradeUrl: string | null = null) {
    super(`Orqea: ${code} (${status}${orqeaCode ? ` ${orqeaCode}` : ""})`);
    this.name = "OrqeaError";
    this.code = code;
    this.status = status;
    this.orqeaCode = orqeaCode;
    this.upgradeUrl = upgradeUrl;
  }

  /** L'identité n'est plus valable : l'exécution doit s'arrêter. */
  get isAuthFailure(): boolean {
    return this.code === "unauthorized" || this.code === "token_revoked" || this.code === "token_scope";
  }

  get retryable(): boolean {
    return this.code === "unavailable" || this.code === "rate_limited";
  }
}

/** Erreur du fournisseur de modèle (indisponible, clé refusée…). */
export class ModelError extends Error {
  readonly code: "unavailable" | "rate_limited" | "auth" | "invalid_request" | "aborted";
  readonly retryable: boolean;

  constructor(code: ModelError["code"], message: string) {
    super(message);
    this.name = "ModelError";
    this.code = code;
    this.retryable = code === "unavailable" || code === "rate_limited";
  }
}

/** Erreur de configuration détectée au démarrage (agent mal déclaré, outil inconnu…). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}
