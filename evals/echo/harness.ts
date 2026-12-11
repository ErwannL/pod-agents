/**
 * Banc commun des evals d'Écho (sans modèle et avec modèle) : un faux Orqea par période, branché
 * sur le vrai client du socle, un `UserContext` construit comme par la passerelle, et les outils
 * d'Écho servis par le registre (`@pod/tools`), exactement comme `runAgent` les appelle.
 */

import { nullLogger, type AgentToolset, type Delegation, type ToolExecutionResult, type Trigger } from "@pod/core";
import { createUserContext, type UserContext } from "@pod/core/gateway";
import echo from "../../agents/echo/agent.ts";
import { recordOf, type ToolCallRecord } from "../../agents/echo/src/records.ts";
import { ECHO_V2_TOOLS, echoV2Registry } from "../../agents/echo/src/tools.ts";
import { createFakeOrqea, type FakeOrqea } from "../../agents/echo/test/fake-orqea.ts";
import type { DemoPeriod } from "./fixtures/periods.ts";
import { EVAL_NOW, EVAL_ORIGIN, EVAL_TIMEZONE, USERS, workspace, type UserKey } from "./fixtures/workspace.ts";

export const REVOKED_EVAL_TOKEN = "eval-jeton-revoque";

export function fakeOrqeaFor(period: Pick<DemoPeriod, "cards" | "events">): FakeOrqea {
  return createFakeOrqea(workspace(period.cards, period.events), { publicOrigin: EVAL_ORIGIN, now: () => EVAL_NOW });
}

export interface EvalContextOptions {
  readonly trigger?: Trigger;
  readonly delegation?: Delegation | null;
  /** Jeton à utiliser à la place de celui de l'utilisateur (jeton révoqué…). */
  readonly token?: string;
}

/** Contexte d'Écho pour un utilisateur de démo, tel que la passerelle le construit. */
export function contextFor(user: UserKey = "alice", options: EvalContextOptions = {}): UserContext {
  return createUserContext({
    token: options.token ?? USERS[user].token,
    user: { id: USERS[user].id, name: USERS[user].name, locale: "fr", timeZone: EVAL_TIMEZONE },
    agentId: "echo",
    trigger: options.trigger ?? "chat",
    delegation: options.delegation ?? null,
  });
}

/**
 * Outils d'Écho servis par le registre, contre ce faux Orqea. Par défaut, ceux que l'agent déclare
 * (V1) ; `ECHO_V2_TOOLS` ajoute les propositions.
 */
export function toolsetFor(fake: FakeOrqea, tools: readonly string[] = echo.tools): AgentToolset {
  return echoV2Registry().toolsetFor(
    { id: "echo", tools, resultLimits: echo.resultLimits ?? {} },
    { orqea: fake.client(), links: fake.links, now: () => EVAL_NOW },
  );
}

/** Appelle un outil d'Écho comme la boucle `runAgent` le ferait. */
export async function callTool(
  fake: FakeOrqea,
  name: string,
  input: unknown,
  ctx: UserContext = contextFor("alice"),
): Promise<{ result: ToolExecutionResult; record: ToolCallRecord }> {
  const call = { callId: `eval_${name}`, name, input };
  const result = await toolsetFor(fake, ECHO_V2_TOOLS).execute(call, {
    ctx,
    signal: new AbortController().signal,
    logger: nullLogger,
    timeoutMs: 10_000,
  });
  return { result, record: recordOf(call, result) };
}

export async function collectFor(
  period: DemoPeriod,
  user: UserKey = "alice",
  args: Record<string, unknown> = { ...period.request },
): Promise<ToolCallRecord> {
  return (await callTool(fakeOrqeaFor(period), "collect_activity", args, contextFor(user))).record;
}

/** Titre neutre (le titre humain de la période peut contenir des nombres hors faits). */
export function reportTitle(period: DemoPeriod): string {
  return `Compte rendu du ${period.request.from} au ${period.request.to}`;
}
