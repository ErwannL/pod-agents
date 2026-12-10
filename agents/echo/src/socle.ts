/**
 * ─────────────────────────────────────────────────────────────────────────────────────────
 * PROVISOIRE — à remplacer par l'import du socle.
 *
 * Ce fichier est le SEUL point d'Écho qui suppose l'API du socle commun (branche
 * `feat/core-socle`, thread Kéa). Il suit le cahier commun (`defineAgent`, outils déclarés
 * avec nom, description, schéma, handler, niveau ; `UserContext` ; propositions ;
 * délégation SEC-14). Au rebasage, son contenu devient une liste de réexportations :
 *
 *   export { defineAgent, type AgentConfig, type UserContext, type ToolContext, ... } from "@pod-agents/core";
 *   export { type Proposal, ... } from "@pod-agents/proposals";
 *
 * et les écarts de nommage avec le vrai socle se corrigent ici, sans toucher au reste.
 * ─────────────────────────────────────────────────────────────────────────────────────────
 */

import type {
  ToolContextPort,
  ToolLevel,
  ToolResult,
  ToolUserPort,
  JsonSchemaObject,
} from "../../../packages/tools/src/collect_activity.js";

export type {
  JsonSchemaObject,
  OrqeaClientPort as OrqeaClient,
  OrqeaRequest,
  OrqeaResponse,
  ToolError,
  ToolErrorCode,
  ToolLevel,
  ToolResult,
} from "../../../packages/tools/src/collect_activity.js";

/** Déclencheurs d'un agent (cahier commun, v2). */
export type Trigger = "chat" | "schedule" | "event";

/**
 * Délégation SEC-14 : créée par l'utilisateur dans Orqea, frappée et révoquée par Orqea.
 * Un agent qui agit sans l'utilisateur ne le fait que dans ce cadre.
 */
export interface Delegation {
  readonly id: string;
  readonly agentId: string;
  readonly ownerUserId: string;
  readonly boardIds: readonly string[];
  /** Outils que l'agent peut appeler sous cette délégation. */
  readonly tools: readonly string[];
  /** Écritures autorisées sans confirmation (par défaut aucune). */
  readonly writesWithoutConfirmation: readonly string[];
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly expiresAt: string | null;
}

/** Contexte utilisateur : construit uniquement par la passerelle, immuable (SEC-01). */
export interface UserContext extends ToolUserPort {
  readonly userId: string;
  readonly delegation?: Delegation;
}

/** Trace d'un appel d'outil dans l'exécution en cours (jamais le jeton). */
export interface ToolCallRecord {
  readonly tool: string;
  readonly args: unknown;
  readonly result: ToolResult<unknown>;
}

export interface RunState {
  readonly agentId: string;
  readonly trigger: Trigger;
  /** Appels d'outils déjà faits dans cette exécution, dans l'ordre. */
  readonly toolCalls: readonly ToolCallRecord[];
}

export interface ToolContext extends ToolContextPort {
  readonly user: UserContext;
  readonly run?: RunState;
}

export interface ToolDefinition<TData = unknown> {
  readonly name: string;
  readonly description: string;
  readonly level: ToolLevel;
  readonly inputSchema: JsonSchemaObject;
  readonly handler: (args: unknown, ctx: ToolContext) => Promise<ToolResult<TData>>;
}

export interface AgentConfig {
  readonly id: string;
  readonly name: string;
  /** `auto` : résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). */
  readonly model: string;
  /** Chemin du prompt système, relatif au dossier de l'agent. */
  readonly systemPrompt: string;
  readonly tools: readonly string[];
  readonly maxIterations: number;
  readonly triggers: readonly Trigger[];
}

const AGENT_ID = /^[a-z][a-z0-9]*$/;
const TOOL_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;
const TRIGGERS: readonly Trigger[] = ["chat", "schedule", "event"];

/** Déclare un agent (cahier commun). Le socle ajoutera l'enregistrement et la résolution des outils. */
export function defineAgent<const C extends AgentConfig>(config: C): Readonly<C> {
  if (!AGENT_ID.test(config.id)) throw new Error(`Identifiant d'agent invalide : ${config.id}`);
  if (config.name.trim() === "") throw new Error("Nom d'agent vide");
  if (!Number.isInteger(config.maxIterations) || config.maxIterations < 1 || config.maxIterations > 8) {
    throw new Error("maxIterations doit être un entier entre 1 et 8");
  }
  for (const tool of config.tools) {
    if (!TOOL_NAME.test(tool)) throw new Error(`Nom d'outil invalide (snake_case, verbe d'abord) : ${tool}`);
    if (tool === "orqea_api") throw new Error("orqea_api n'est jamais enregistré dans le Pod (SEC-04)");
  }
  if (new Set(config.tools).size !== config.tools.length) throw new Error("Outil déclaré deux fois");
  if (config.triggers.length === 0 || config.triggers.some((t) => !TRIGGERS.includes(t))) {
    throw new Error("Déclencheurs invalides");
  }
  return Object.freeze({ ...config, tools: Object.freeze([...config.tools]), triggers: Object.freeze([...config.triggers]) });
}

// ── Propositions (socle `packages/proposals`, cahier commun v2) ──────────────────────────

/**
 * L'appel exact que le front enverra à Orqea, avec le jeton de l'utilisateur, s'il confirme.
 * Le Pod n'exécute jamais une proposition en V2 interactif.
 */
export interface ProposedCall {
  readonly method: "POST" | "PUT" | "PATCH";
  readonly path: string;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface ProposalRecipient {
  readonly id: string;
  readonly name: string;
}

export interface Proposal {
  readonly kind: "proposal";
  readonly tool: string;
  readonly agentId: string;
  /** Libellé de la carte « Confirmer / Annuler ». */
  readonly summary: string;
  readonly call: ProposedCall;
  /** Ce que l'utilisateur voit avant de confirmer : le texte exact et les destinataires. */
  readonly preview: {
    readonly text: string;
    readonly title?: string;
    readonly subject?: string;
    readonly recipients?: readonly ProposalRecipient[];
    readonly target: { readonly kind: "task" | "list" | "board"; readonly id: string; readonly name?: string };
  };
}
