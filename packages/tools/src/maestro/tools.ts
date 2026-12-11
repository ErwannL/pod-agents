/**
 * Outils de Maestro déclarés au registre du socle (`defineTool`), comme les lectures partagées.
 *
 * Chaque outil branche la logique de Maestro (`list-*.ts`, `get-workload.ts`, `propose-*.ts`) sur le
 * `ToolContext` du socle :
 * - lectures par clé de route du catalogue `ORQEA_ROUTES` (`tc.orqea`, GET seulement) ;
 * - échecs métier rendus par `ToolError` (`not_found`, `encrypted_board` → `denied`, `invalid_plan`,
 *   `plan_too_large`, `invalid_rule` → `invalid_input`, `not_owner`, `rules_limit` → `denied`), les
 *   problèmes de validation listés dans le message pour que le modèle corrige ;
 * - erreurs d'Orqea (jeton révoqué, portée, panne) laissées au registre, qui les normalise ;
 * - un outil `propose_*` rend `{ proposal }` (`@pod/proposals`) : le registre le revalide
 *   (`parseProposal`) et la boucle l'émet en événement `proposal`. Le front l'exécute, jamais le Pod.
 */
import type { ToolOutcome } from "@pod/core";
import type { z } from "zod";
import { ToolError, defineTool, type ToolContext, type ToolDefinition } from "../registry.ts";
import { isFailure } from "./board-data.ts";
import { getWorkload } from "./get-workload.ts";
import { listBoardCards } from "./list-board-cards.ts";
import { listMembers } from "./list-members.ts";
import type { MaestroTool, MaestroToolContext, ProposeOutcome, ToolErrorCode, ToolFailure } from "./ports.ts";
import { proposePlan } from "./propose-plan.ts";
import { proposeRule } from "./propose-rule.ts";

const OUTCOME: Readonly<Record<ToolErrorCode, ToolOutcome>> = {
  not_found: "not_found",
  encrypted_board: "denied",
  invalid_input: "invalid_input",
  invalid_plan: "invalid_input",
  plan_too_large: "invalid_input",
  invalid_rule: "invalid_input",
  not_owner: "denied",
  rules_limit: "denied",
};

/** Problèmes listés au plus dans un message d'échec (le reste est compté). */
const MAX_ISSUES = 25;
/** Sous la limite de chaîne des résultats d'outils (4 000 caractères) : le message n'est pas tronqué. */
const MAX_MESSAGE = 3_800;

/** Message d'échec pour le modèle : la phrase, puis un problème par ligne (`chemin [code] message`). */
export function failureMessage(f: ToolFailure): string {
  if (!f.issues || f.issues.length === 0) return f.message;
  const lines = f.issues.slice(0, MAX_ISSUES).map((i) => `- ${i.path || "(plan)"} [${i.code}] ${i.message}`);
  if (f.issues.length > MAX_ISSUES) lines.push(`- … et ${f.issues.length - MAX_ISSUES} autre(s) problème(s)`);
  const text = `${f.message}\nProblèmes (${f.issues.length}) :\n${lines.join("\n")}`;
  return text.length <= MAX_MESSAGE ? text : `${text.slice(0, MAX_MESSAGE - 1)}…`;
}

/** `not_found` : le message exact des outils partagés (aucune différence entre outils, SEC-05). */
function notFoundMessage(locale: string): string {
  return locale === "en" ? "Not found (or not accessible to you)." : "Introuvable (ou inaccessible pour vous).";
}

export function toToolError(f: ToolFailure, locale = "fr"): ToolError {
  const message = f.error === "not_found" ? notFoundMessage(locale) : failureMessage(f);
  return new ToolError(f.error, message, OUTCOME[f.error]);
}

function contextOf(tc: ToolContext): MaestroToolContext {
  return { orqea: tc.orqea, now: () => tc.now, locale: tc.user.locale, agentId: tc.agentId };
}

function readTool<S extends z.ZodObject>(t: MaestroTool<S, unknown>): ToolDefinition<S> {
  return defineTool({
    name: t.name,
    description: t.description,
    level: "read",
    activity: t.activity,
    input: t.schema,
    async handler(input, tc) {
      const out = await t.handler(input, contextOf(tc));
      if (isFailure(out)) throw toToolError(out, tc.user.locale);
      return out;
    },
  });
}

function proposeTool<S extends z.ZodObject>(t: MaestroTool<S, ProposeOutcome>): ToolDefinition<S> {
  return defineTool({
    name: t.name,
    description: t.description,
    level: "propose",
    activity: t.activity,
    input: t.schema,
    async handler(input, tc) {
      const out = await t.handler(input, contextOf(tc));
      if (out.kind === "rejected") throw toToolError(out.failure, tc.user.locale);
      return { proposal: out.proposal };
    },
  });
}

export const listBoardCardsTool = readTool(listBoardCards);
export const listMembersTool = readTool(listMembers);
export const getWorkloadTool = readTool(getWorkload);
export const proposePlanTool = proposeTool(proposePlan);
export const proposeRuleTool = proposeTool(proposeRule);

/** Outils propres à Maestro, enregistrés par `createDefaultRegistry` (`packages/tools/src/index.ts`). */
export const MAESTRO_TOOLS = [listBoardCardsTool, listMembersTool, getWorkloadTool, proposePlanTool, proposeRuleTool] as const;
