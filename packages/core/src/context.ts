// Contexte utilisateur (SEC-01, SEC-11, SEC-14).
//
// Un UserContext porte l'identité vérifiée par la passerelle, l'agent concerné, l'identifiant de
// corrélation et, pour une exécution différée, la délégation. Il est immuable (gelé en profondeur).
//
// Le jeton `pod` n'est PAS une propriété du contexte : il vit dans une WeakMap privée de ce module.
// Conséquences : `JSON.stringify(ctx)`, `console.log(ctx)` ou un log ne peuvent pas le contenir, et
// seul le client Orqea du socle (qui importe `tokenOf`) peut le lire. Ni les outils, ni les agents,
// ni le modèle n'y ont accès : `tokenOf` n'est pas exporté par `@pod/core`.

export type Trigger = "chat" | "schedule" | "event";

export const TRIGGERS: readonly Trigger[] = Object.freeze(["chat", "schedule", "event"]);

export interface UserIdentity {
  /** Identifiant Orqea de l'utilisateur, lu dans la réponse de `GET /api/user/me`. Jamais fourni par le modèle. */
  readonly id: string;
  /** Nom affichable (username Orqea), jamais l'adresse e-mail. */
  readonly name: string | null;
  /** Langue de l'interface, `fr` par défaut. */
  readonly locale: string;
  /** Fuseau horaire IANA, `Europe/Paris` par défaut. */
  readonly timeZone: string;
  /** Plan Orqea (`free`, `pro`…), s'il est connu. */
  readonly plan: string | null;
}

/** Délégation créée par l'utilisateur dans Orqea (SEC-14). Frappée et révoquée par Orqea, jamais par le Pod. */
export interface Delegation {
  readonly id: string;
  readonly agentId: string;
  readonly boardIds: readonly string[];
  /** Liste visée, quand la délégation porte sur une seule liste d'un board (Tamis : la liste d'entrée). */
  readonly listId?: string | null;
  readonly tools: readonly string[];
  /**
   * Outils de niveau `delegated` autorisés à écrire sans confirmation (par défaut aucun). Un tel outil
   * doit AUSSI figurer dans `tools`.
   */
  readonly writesWithoutConfirmation: readonly string[];
  /** Date de création de la délégation dans Orqea (ISO 8601, UTC), si Orqea la donne. */
  readonly createdAt?: string;
  /**
   * Réglages propres à l'agent, choisis par l'utilisateur dans l'écran de délégation d'Orqea (ex. modèle
   * et cadence d'un rapport programmé). Valeurs simples, jamais de contenu de carte ; clés préfixées par
   * l'id de l'agent (`echo.template`). Lus par la passerelle dans la réponse d'Orqea, jamais par le modèle.
   */
  readonly options?: Readonly<Record<string, string | number | boolean>>;
  /**
   * Dépôt de code visé (`propriétaire/nom`), quand la délégation porte sur un dépôt (Castor : réparation
   * de CI). Facultatif : absent pour les agents qui ne touchent pas au code. Fixé par Orqea, jamais lu
   * dans une sortie du modèle.
   */
  readonly repo?: string | null;
  /**
   * Motif des branches où l'agent peut écrire sous cette délégation (ex. `agent/*`). Facultatif ; l'outil
   * qui écrit le vérifie, et Orqea le revérifie côté serveur.
   */
  readonly branchPattern?: string | null;
}

export interface UserContext {
  readonly user: UserIdentity;
  readonly agentId: string;
  readonly correlationId: string;
  readonly trigger: Trigger;
  readonly delegation: Delegation | null;
}

const tokens = new WeakMap<UserContext, string>();

/** Interne au socle : enregistre le jeton d'un contexte. Appelé par `createUserContext` seulement. */
export function attachToken(ctx: UserContext, token: string): void {
  tokens.set(ctx, token);
}

/** Interne au socle : le jeton `pod` d'un contexte construit par la passerelle. */
export function tokenOf(ctx: UserContext): string {
  const token = tokens.get(ctx);
  if (token === undefined) {
    throw new Error("UserContext inconnu : seul createUserContext (passerelle) construit un contexte.");
  }
  return token;
}

/** Vrai si le contexte a été construit par `createUserContext` (et non forgé à la main). */
export function isUserContext(value: unknown): value is UserContext {
  return typeof value === "object" && value !== null && tokens.has(value as UserContext);
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}
