// Point d'entrée réservé à la passerelle (`@pod/core/gateway`).
// Une règle ESLint (`no-restricted-imports`) interdit cet import dans packages/ et agents/ :
// seul le code de gateway/ (et les tests) construit un UserContext (SEC-01).

import { randomUUID } from "node:crypto";
import {
  TRIGGERS,
  attachToken,
  deepFreeze,
  type Delegation,
  type Trigger,
  type UserContext,
  type UserIdentity,
} from "./context.ts";

export interface CreateUserContextInput {
  /** Jeton `pod` présenté par le front (ou jeton de délégation pour un déclencheur différé). */
  token: string;
  /** Identité telle que renvoyée par Orqea pour CE jeton (`GET /api/user/me`), jamais lue dans le corps de la requête. */
  user: {
    id: string | number;
    name?: string | null;
    locale?: string | null;
    timeZone?: string | null;
    plan?: string | null;
  };
  agentId: string;
  trigger?: Trigger;
  delegation?: Delegation | null;
  correlationId?: string;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function createUserContext(input: CreateUserContextInput): UserContext {
  const token = input.token;
  if (typeof token !== "string" || token.length < 8 || /\s/.test(token)) {
    throw new Error("Jeton pod invalide.");
  }
  const id = String(input.user.id);
  if (!ID_PATTERN.test(id)) {
    throw new Error("Identifiant utilisateur Orqea invalide.");
  }
  const trigger = input.trigger ?? "chat";
  if (!TRIGGERS.includes(trigger)) {
    throw new Error(`Déclencheur inconnu : ${String(trigger)}`);
  }
  const delegation = input.delegation ?? null;
  // SEC-14 : un agent qui agit sans l'utilisateur ne le fait que sur une délégation.
  if (trigger !== "chat" && delegation === null) {
    throw new Error("Un déclencheur différé exige une délégation (SEC-14).");
  }
  if (delegation !== null && delegation.agentId !== input.agentId) {
    throw new Error("La délégation ne vise pas cet agent.");
  }
  const user: UserIdentity = {
    id,
    name: input.user.name ?? null,
    locale: normaliseLocale(input.user.locale),
    timeZone: input.user.timeZone || "Europe/Paris",
    plan: input.user.plan ?? null,
  };
  const ctx: UserContext = deepFreeze({
    user,
    agentId: input.agentId,
    correlationId: input.correlationId ?? randomUUID(),
    trigger,
    delegation: delegation ? structuredClone(delegation) : null,
  });
  attachToken(ctx, token);
  return ctx;
}

function normaliseLocale(locale: string | null | undefined): string {
  if (!locale) return "fr";
  const short = locale.toLowerCase().split(/[-_]/)[0] ?? "fr";
  return /^[a-z]{2,3}$/.test(short) ? short : "fr";
}

export type { UserContext } from "./context.ts";
