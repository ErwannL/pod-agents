// Registre d'outils du Pod.
//
// Un outil = nom (snake_case, verbe d'abord), description, schéma d'entrée (zod, d'où le schéma
// JSON montré au modèle), handler, niveau `read` | `propose` | `delegated`.
//
// `delegated` : seule écriture faite par le Pod lui-même, sans clic, et seulement sous une délégation
// qui la nomme dans `writesWithoutConfirmation` (SEC-08, SEC-14), en différé (`schedule` | `event`).
// Son handler reçoit en plus `tc.writer`, limité aux routes `delegatedWrite: true` du catalogue.
//
// `workspace: true` (indépendant du niveau) : l'outil écrit dans la copie de travail JETABLE d'un
// run d'agent tenue par Orqea (Castor). Son handler reçoit `tc.workspace`, limité aux routes
// `workspaceWrite: true` du catalogue ; un outil qui ne le déclare pas ne le reçoit jamais.
//
// Garanties portées par le CODE (jamais par le prompt) :
// - SEC-04 : `orqea_api` et tout outil générique sont refusés à l'enregistrement ; un handler ne
//   reçoit qu'un lecteur GET limité au catalogue `ORQEA_ROUTES` (pas de requête libre, pas d'écriture).
// - Aucun schéma ne peut exposer un identifiant d'utilisateur, de propriétaire ni un jeton
//   (`assertSafeSchema`, revérifié par le test de schéma).
// - L'entrée du modèle est revalidée (objet strict : une clé inconnue comme `userId` est refusée).
// - Résultats mis aux limites (50 éléments, taille), erreurs normalisées (`not_found`, jamais
//   `forbidden`), journalisation sans contenu.

import {
  FORBIDDEN_TOOL_NAMES,
  OrqeaError,
  shapeToolResult,
  DEFAULT_RESULT_LIMITS,
  type AgentToolset,
  type LinkPolicy,
  type OrqeaClient,
  type OrqeaReader,
  type OrqeaWriter,
  type ResultLimits,
  type ToolExecutionEnv,
  type ToolExecutionResult,
  type ToolInvocation,
  type ToolOutcome,
  type ToolSpec,
  type Delegation,
  type Trigger,
  type UserContext,
} from "@pod/core";
import { parseProposal } from "@pod/proposals";
import { z } from "zod";

export type ToolLevel = "read" | "propose" | "delegated";

export const TOOL_LEVELS: readonly ToolLevel[] = Object.freeze(["read", "propose", "delegated"]);

/** Ce qu'un handler reçoit. Pas de jeton, pas d'accès HTTP libre. */
export interface ToolContext {
  /** Lecteur GET de l'API Orqea, lié au jeton de l'utilisateur (invisible ici). */
  readonly orqea: OrqeaReader;
  /** Présent pour un outil `delegated` seulement, une fois la délégation vérifiée. */
  readonly writer?: OrqeaWriter;
  /** Présent pour un outil qui déclare `workspace: true` seulement : copie de travail d'un run. */
  readonly workspace?: OrqeaWriter;
  readonly links: LinkPolicy;
  /** L'utilisateur pour qui l'outil agit : sert seulement à filtrer en défense (ex. le temps Chrono). */
  readonly user: { readonly id: string; readonly locale: string; readonly timeZone: string };
  /** Agent qui appelle l'outil (une proposition `propose_*` porte cet id). */
  readonly agentId: string;
  /** Déclencheur de l'exécution : `chat`, `schedule` ou `event`. */
  readonly trigger: Trigger;
  /** Délégation de l'exécution différée (SEC-14), `null` en `chat`. Lecture seule. */
  readonly delegation: Delegation | null;
  readonly now: Date;
  readonly signal: AbortSignal;
}

export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  readonly name: string;
  readonly description: string;
  readonly input: S;
  readonly level: ToolLevel;
  /** Libellé de l'indicateur d'activité (« consulte vos tâches »). */
  readonly activity?: { readonly fr: string; readonly en: string };
  /**
   * L'outil écrit dans la copie de travail jetable d'un run (routes `workspaceWrite`) : son handler
   * reçoit `tc.workspace`. À déclarer seulement si le cahier de l'agent le justifie.
   */
  readonly workspace?: true;
  handler(input: z.output<S>, tc: ToolContext): Promise<unknown>;
}

/** Erreur métier d'un handler (ex. board chiffré), renvoyée au modèle sans être une panne. */
export class ToolError extends Error {
  readonly code: string;
  readonly outcome: ToolOutcome;

  constructor(code: string, message: string, outcome: ToolOutcome = "error") {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.outcome = outcome;
  }
}

const TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** Noms de propriétés interdits dans un schéma d'entrée (identité, propriétaire, secret). */
export const FORBIDDEN_PROPERTY_PATTERNS: readonly RegExp[] = [
  /^(?:user|owner|board_?owner|creator)_?ids?$/i,
  /owner/i,
  /token|secret|password|passphrase|api_?key|authorization|bearer|cookie|session|credential/i,
  /^(?:email|e_?mail)$/i,
];

/** Propriétés qui trahissent un outil générique (SEC-04). */
export const GENERIC_PROPERTY_PATTERNS: readonly RegExp[] = [/^(?:method|endpoint|url|uri|sql|http_?path|api_?path)$/i];

export function defineTool<S extends z.ZodObject>(def: ToolDefinition<S>): ToolDefinition<S> {
  return Object.freeze(def);
}

/** Schéma JSON d'un outil, tel que montré au modèle. */
export function jsonSchemaOf(tool: ToolDefinition): Record<string, unknown> {
  const schema = z.toJSONSchema(tool.input, { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

/** Liste toutes les propriétés d'un schéma JSON (récursif). */
export function schemaPropertyNames(schema: unknown, out: string[] = []): string[] {
  if (Array.isArray(schema)) {
    for (const s of schema) schemaPropertyNames(s, out);
  } else if (schema && typeof schema === "object") {
    const obj = schema as Record<string, unknown>;
    if (obj.properties && typeof obj.properties === "object") {
      for (const key of Object.keys(obj.properties)) out.push(key);
    }
    for (const value of Object.values(obj)) schemaPropertyNames(value, out);
  }
  return out;
}

/** Lève si le schéma expose une identité, un propriétaire, un jeton, ou trahit un outil générique. */
export function assertSafeSchema(tool: ToolDefinition): void {
  for (const prop of schemaPropertyNames(jsonSchemaOf(tool))) {
    if (FORBIDDEN_PROPERTY_PATTERNS.some((p) => p.test(prop))) {
      throw new Error(`Outil ${tool.name} : la propriété « ${prop} » est interdite dans un schéma (identité, propriétaire ou secret).`);
    }
    if (GENERIC_PROPERTY_PATTERNS.some((p) => p.test(prop))) {
      throw new Error(`Outil ${tool.name} : la propriété « ${prop} » trahit un outil générique (SEC-04).`);
    }
  }
}

export interface ToolsetDeps {
  orqea: OrqeaClient;
  links: LinkPolicy;
  resultLimits?: Partial<ResultLimits>;
  now?: () => Date;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register<S extends z.ZodObject>(tool: ToolDefinition<S>): this {
    if (!TOOL_NAME.test(tool.name)) throw new Error(`Nom d'outil invalide : « ${tool.name} » (snake_case, verbe d'abord).`);
    if (FORBIDDEN_TOOL_NAMES.has(tool.name)) throw new Error(`L'outil « ${tool.name} » ne peut jamais être enregistré (SEC-04).`);
    if (this.tools.has(tool.name)) throw new Error(`Outil déjà enregistré : ${tool.name}.`);
    if (!TOOL_LEVELS.includes(tool.level)) throw new Error(`Outil ${tool.name} : niveau inconnu.`);
    if (tool.level === "propose" && !tool.name.startsWith("propose_")) {
      throw new Error(`Outil ${tool.name} : un outil de niveau « propose » commence par propose_.`);
    }
    if (tool.level !== "propose" && tool.name.startsWith("propose_")) {
      throw new Error(`Outil ${tool.name} : un outil propose_ doit avoir le niveau « propose ».`);
    }
    if (!tool.description.trim()) throw new Error(`Outil ${tool.name} : description vide.`);
    if (tool.workspace !== undefined && tool.workspace !== true) throw new Error(`Outil ${tool.name} : workspace vaut true ou est absent.`);
    const schema = jsonSchemaOf(tool as unknown as ToolDefinition);
    if (schema.type !== "object" || schema.additionalProperties !== false) {
      throw new Error(`Outil ${tool.name} : l'entrée doit être un objet strict (z.strictObject).`);
    }
    assertSafeSchema(tool as unknown as ToolDefinition);
    this.tools.set(tool.name, tool as unknown as ToolDefinition);
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /** Vérifie qu'un agent ne déclare que des outils enregistrés. */
  assertKnown(agentId: string, names: readonly string[]): void {
    const unknown = names.filter((n) => !this.tools.has(n));
    if (unknown.length > 0) throw new Error(`Agent ${agentId} : outil(s) inconnu(s) : ${unknown.join(", ")}.`);
  }

  /** Outils d'un agent, prêts pour la boucle : seuls ceux qu'il déclare sont visibles et exécutables. */
  toolsetFor(agent: { id: string; tools: readonly string[]; resultLimits?: Partial<ResultLimits> }, deps: ToolsetDeps): AgentToolset {
    this.assertKnown(agent.id, agent.tools);
    const tools = agent.tools.map((n) => this.tools.get(n)!);
    const byName = new Map(tools.map((t) => [t.name, t]));
    const limits: ResultLimits = { ...DEFAULT_RESULT_LIMITS, ...(agent.resultLimits ?? {}), ...(deps.resultLimits ?? {}) };
    const specs: ToolSpec[] = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: jsonSchemaOf(t) }));
    return {
      specs,
      activityLabel: (name, locale) => {
        const a = byName.get(name)?.activity;
        if (!a) return locale === "en" ? "is looking it up…" : "consulte Orqea…";
        return locale === "en" ? a.en : a.fr;
      },
      execute: (call, env) => executeTool(byName.get(call.name), call, env, deps, limits),
    };
  }
}

async function executeTool(
  tool: ToolDefinition | undefined,
  call: ToolInvocation,
  env: ToolExecutionEnv,
  deps: ToolsetDeps,
  limits: ResultLimits,
): Promise<ToolExecutionResult> {
  const started = Date.now();
  const log = env.logger.child({ tool: call.name });
  const done = (outcome: ToolOutcome, payload: unknown, isError: boolean): ToolExecutionResult => {
    const shaped = shapeToolResult(payload, limits);
    log.info("tool.call", {
      outcome,
      durationMs: Date.now() - started,
      items: shaped.items,
      truncated: shaped.truncated,
      bytes: shaped.json.length,
    });
    return { content: shaped.json, isError, outcome, items: shaped.items, truncated: shaped.truncated };
  };

  if (!tool) {
    return done("unknown_tool", { error: "unknown_tool", message: `Outil inconnu : ${call.name}.` }, true);
  }
  const delegation = env.ctx.delegation;
  if (delegation && !delegation.tools.includes(tool.name)) {
    return done("denied", { error: "not_allowed", message: "Cet outil n'est pas couvert par la délégation." }, true);
  }
  if (tool.level === "delegated") {
    // SEC-08 / SEC-14 : écriture sans clic seulement en différé, sous une délégation qui la nomme.
    if (env.ctx.trigger === "chat" || !delegation || !delegation.writesWithoutConfirmation.includes(tool.name)) {
      return done("denied", { error: "not_allowed", message: "Cette écriture exige une délégation qui l'autorise sans confirmation." }, true);
    }
  }
  const parsed = tool.input.safeParse(call.input ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message }));
    return done("invalid_input", { error: "invalid_input", issues }, true);
  }
  const input = parsed.data as Record<string, unknown>;
  if (delegation && input.boardId !== undefined && !delegation.boardIds.includes(String(input.boardId))) {
    return done("not_found", notFoundPayload(env.ctx), true);
  }

  const timeout = AbortSignal.timeout(env.timeoutMs);
  const signal = AbortSignal.any([env.signal, timeout]);
  const tc: ToolContext = {
    orqea: deps.orqea.reader(env.ctx, signal),
    ...(tool.level === "delegated" ? { writer: deps.orqea.writer(env.ctx, signal) } : {}),
    ...(tool.workspace === true ? { workspace: deps.orqea.workspaceWriter(env.ctx, signal) } : {}),
    links: deps.links,
    user: { id: env.ctx.user.id, locale: env.ctx.user.locale, timeZone: env.ctx.user.timeZone },
    agentId: env.ctx.agentId,
    trigger: env.ctx.trigger,
    delegation: env.ctx.delegation,
    now: deps.now?.() ?? new Date(),
    signal,
  };
  try {
    const data = await tool.handler(parsed.data, tc);
    if (tool.level === "propose") {
      // Un outil propose_* ne fait que décrire l'appel ; le front l'exécutera après confirmation.
      const proposal = parseProposal((data as { proposal?: unknown } | null)?.proposal);
      if (proposal.tool !== tool.name || proposal.agentId !== env.ctx.agentId) {
        throw new Error("Proposition incohérente avec l'outil ou l'agent.");
      }
      const result = done("ok", { proposed: true, summary: proposal.summary, note: "En attente de confirmation par l'utilisateur." }, false);
      return { ...result, proposal };
    }
    return done("ok", data, false);
  } catch (err) {
    if (err instanceof OrqeaError) {
      if (err.code === "not_found") return done("not_found", notFoundPayload(env.ctx), true);
      if (err.isAuthFailure) return done("unauthorized", { error: "unauthorized", message: "Session expirée." }, true);
      if (err.code === "invalid_request") return done("error", { error: "invalid_request", message: "Requête refusée par Orqea." }, true);
      return done("unavailable", { error: "unavailable", message: "Orqea ne répond pas pour le moment." }, true);
    }
    if (err instanceof ToolError) return done(err.outcome, { error: err.code, message: err.message }, true);
    if (timeout.aborted) return done("timeout", { error: "timeout", message: "Orqea a mis trop de temps à répondre." }, true);
    log.error("tool.crash", { errorName: err instanceof Error ? err.name : "unknown" });
    return done("error", { error: "internal", message: "Erreur interne de l'outil." }, true);
  }
}

function notFoundPayload(ctx: UserContext): { error: "not_found"; message: string } {
  return {
    error: "not_found",
    message: ctx.user.locale === "en" ? "Not found (or not accessible to you)." : "Introuvable (ou inaccessible pour vous).",
  };
}
