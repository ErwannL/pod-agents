/**
 * Écho V3 — les pièces que le traitement programmé (`scheduled.ts`, `runDeferred` de l'agent, appelé
 * par l'exécuteur différé de la passerelle) branche dans `runScheduledReport` (`schedule.ts`) :
 *
 * - `generateScheduledReport` : la rédaction (`deps.generate`), par `runEcho` sous le contexte
 *   délégué (déclencheur `schedule`), avec un jeu d'outils réduit à la collecte
 *   (`echoScheduledToolset`) : le modèle ne voit ni proposition ni dépôt ;
 * - `depositThroughTools` : le dépôt (`deps.deposit`), par les outils `delegated`
 *   `deposit_report_card` et `notify_author` du registre (`echoDepositToolset`). Le registre refuse
 *   en `chat`, hors délégation, hors `writesWithoutConfirmation` et hors des boards délégués ; les
 *   outils relisent le board et n'écrivent que par les routes `delegatedWrite` d'Orqea.
 *
 * Le dépôt n'a lieu qu'après la vérification de `runEcho` : c'est l'orchestrateur qui appelle ces
 * outils, jamais le modèle.
 */

import {
  nullLogger,
  type AgentToolset,
  type LinkPolicy,
  type LoadedAgent,
  type Logger,
  type RunAgentOptions,
  type UserContext,
} from "@pod/core";
import { createDefaultRegistry, type ToolRegistry, type ToolsetDeps } from "@pod/tools";
import type { Period } from "./dates.ts";
import { runEcho } from "./run.ts";
import { DEPOSIT_WRITES, type DepositAction, type ScheduledReport } from "./schedule.ts";
import { buildTemplateMessage } from "./templates.ts";
import { ECHO_DEPOSIT_TOOLS, ECHO_SCHEDULED_TOOLS, type EchoDepositToolName } from "./tools.ts";
import type { VerificationResult } from "./verifier/index.ts";

/** Délai d'un appel de dépôt (le registre l'applique à la lecture de contrôle et à l'écriture). */
export const DEPOSIT_TIMEOUT_MS = 10_000;

/** Outils du modèle pendant la rédaction programmée : la collecte seule, aux limites d'Écho. */
export function echoScheduledToolset(
  deps: ToolsetDeps,
  resultLimits: LoadedAgent["resultLimits"],
  registry: ToolRegistry = createDefaultRegistry(),
): AgentToolset {
  return registry.toolsetFor({ id: "echo", tools: [...ECHO_SCHEDULED_TOOLS], ...(resultLimits ? { resultLimits } : {}) }, deps);
}

/** Outils du dépôt : les deux outils `delegated` d'Écho, et eux seuls. */
export function echoDepositToolset(deps: ToolsetDeps, registry: ToolRegistry = createDefaultRegistry()): AgentToolset {
  return registry.toolsetFor({ id: "echo", tools: [...ECHO_DEPOSIT_TOOLS] }, deps);
}

/** Appel d'outil qui réalise un dépôt. Une notification ne va qu'au porteur du jeton délégué. */
export function depositCall(action: DepositAction, ctx: UserContext): { readonly name: EchoDepositToolName; readonly input: Record<string, unknown> } {
  if (action.kind === "create_card") {
    return {
      name: DEPOSIT_WRITES.card,
      input: {
        boardId: action.boardId,
        listId: action.listId,
        title: action.title,
        text: action.description,
        idempotencyKey: action.idempotencyKey,
      },
    };
  }
  // L'outil n'a pas de destinataire : Orqea notifie le porteur du jeton. Il doit être l'auteur.
  if (action.userId !== ctx.user.id) throw new Error("Dépôt refusé : une notification ne va qu'à l'auteur du rapport.");
  return {
    name: DEPOSIT_WRITES.notification,
    input: {
      boardId: action.boardId,
      title: action.title,
      text: action.body,
      unverified: action.unverified,
      idempotencyKey: action.idempotencyKey,
    },
  };
}

/** Erreur d'un dépôt refusé ou échoué : `runScheduledReport` libère alors la période. */
export class DepositError extends Error {
  readonly outcome: string;

  constructor(outcome: string) {
    super(`Dépôt non effectué (${outcome}).`);
    this.name = "DepositError";
    this.outcome = outcome;
  }
}

/** `deps.deposit` de `runScheduledReport` : le dépôt passe par le registre, sous le contexte délégué. */
export function depositThroughTools(
  toolset: AgentToolset,
  options: { readonly logger?: Logger; readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): (action: DepositAction, ctx: UserContext) => Promise<void> {
  return async (action, ctx) => {
    const { name, input } = depositCall(action, ctx);
    const result = await toolset.execute(
      { callId: `deposit_${name}`, name, input },
      {
        ctx,
        signal: options.signal ?? new AbortController().signal,
        logger: options.logger ?? nullLogger,
        timeoutMs: options.timeoutMs ?? DEPOSIT_TIMEOUT_MS,
      },
    );
    if (result.outcome !== "ok") throw new DepositError(result.outcome);
  };
}

/** Ce qu'il faut à la rédaction programmée, en plus du rapport, de sa période et du contexte délégué. */
export interface ScheduledGenerationDeps {
  readonly agent: LoadedAgent;
  readonly model: RunAgentOptions["model"];
  readonly linkPolicy: LinkPolicy;
  /** `echoScheduledToolset(...)`. */
  readonly toolset: AgentToolset;
  /** Nom affiché du board dans la consigne (sinon « board N »). */
  readonly boardName?: string;
  readonly now?: () => Date;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}

/** Consigne d'un rapport programmé : le modèle de rapport, le board et la période de l'échéance. */
export function scheduledReportMessage(schedule: ScheduledReport, period: Period, boardName?: string): string {
  return buildTemplateMessage(schedule.template, {
    board: { id: schedule.boardId, name: boardName ?? `board ${schedule.boardId}` },
    period,
    timezone: schedule.timezone,
  });
}

/**
 * `deps.generate` de `runScheduledReport` : `runEcho` sous le contexte délégué. Une exécution arrêtée
 * par le socle (tours, budget, refus) n'est pas vérifiée et lève : rien n'est déposé, la période est
 * libérée pour un nouvel essai.
 */
export async function generateScheduledReport(
  deps: ScheduledGenerationDeps,
  input: { readonly schedule: ScheduledReport; readonly period: Period; readonly ctx: UserContext },
): Promise<{ readonly text: string; readonly verification: VerificationResult }> {
  const run = await runEcho({
    agent: deps.agent,
    ctx: input.ctx,
    input: scheduledReportMessage(input.schedule, input.period, deps.boardName),
    toolset: deps.toolset,
    model: deps.model,
    linkPolicy: deps.linkPolicy,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  if (run.verification === null) throw new Error(`Rédaction interrompue (${run.outcome}) : aucun rapport n'est déposé.`);
  return { text: run.text, verification: run.verification };
}
