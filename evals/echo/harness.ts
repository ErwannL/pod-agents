/**
 * Banc commun des evals d'Écho (sans modèle et avec modèle) : un faux Orqea par période,
 * un contexte utilisateur, et l'appel de collect_activity.
 */

import { collectActivity } from "../../packages/tools/src/collect_activity.js";
import type { ToolCallRecord, ToolContext, Trigger } from "../../agents/echo/src/socle.js";
import { createFakeOrqea, type FakeOrqea } from "../../agents/echo/test/fake-orqea.js";
import type { DemoPeriod } from "./fixtures/periods.js";
import { EVAL_NOW, EVAL_ORIGIN, EVAL_TIMEZONE, USERS, workspace, type UserKey } from "./fixtures/workspace.js";

export function fakeOrqeaFor(period: Pick<DemoPeriod, "cards" | "events">): FakeOrqea {
  return createFakeOrqea(workspace(period.cards, period.events), { publicOrigin: EVAL_ORIGIN, now: () => EVAL_NOW });
}

export function contextFor(
  fake: FakeOrqea,
  user: UserKey = "alice",
  run?: { readonly trigger: Trigger; readonly toolCalls: ToolCallRecord[] },
): ToolContext {
  return {
    user: {
      userId: USERS[user].id,
      podToken: USERS[user].token,
      locale: "fr-FR",
      timezone: EVAL_TIMEZONE,
    },
    orqea: fake,
    now: () => EVAL_NOW,
    ...(run ? { run: { agentId: "echo", trigger: run.trigger, toolCalls: run.toolCalls } } : {}),
  };
}

export async function collectFor(
  period: DemoPeriod,
  user: UserKey = "alice",
  args: Record<string, unknown> = { ...period.request },
): Promise<ToolCallRecord> {
  const fake = fakeOrqeaFor(period);
  const result = await collectActivity(args, contextFor(fake, user));
  return { tool: "collect_activity", args, result };
}

/** Titre neutre (le titre humain de la période peut contenir des nombres hors faits). */
export function reportTitle(period: DemoPeriod): string {
  return `Compte rendu du ${period.request.from} au ${period.request.to}`;
}
