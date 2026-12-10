/**
 * ─────────────────────────────────────────────────────────────────────────────────────────
 * ADAPTATEUR PROVISOIRE — seul fichier de Maestro qui suppose l'API du socle.
 *
 * Le socle (`packages/core`, `packages/tools`, `packages/proposals`, branche `feat/core-socle`)
 * n'existait pas quand Maestro V1 a été écrit. Ce fichier déclare donc les interfaces minimales
 * que le cahier commun décrit (`defineAgent`, outil = nom + description + schéma + handler +
 * niveau, client Orqea injecté, contexte utilisateur opaque) et relie à elles les outils de
 * `packages/tools/src/maestro`, qui ne dépendent d'aucun type du socle (`ports.ts`).
 *
 * Brancher le vrai socle = réécrire ce seul fichier :
 *   - `defineAgent`, `AgentDefinition`, `UserContext` ──▶ réexportés de `@pod-agents/core` ;
 *   - `toSocleTool` ──▶ produit la déclaration d'outil du socle (registre de `packages/tools`) ;
 *   - le résultat `proposal` ──▶ format de `@pod-agents/proposals` ;
 *   - `createOrqeaReader` ──▶ remplacé par le client Orqea du socle, passé par `readOnly`.
 * ─────────────────────────────────────────────────────────────────────────────────────────
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  MAESTRO_TOOLS,
  OrqeaHttpError,
  OrqeaUnavailableError,
  schemaIssues,
  type AnyMaestroTool,
  type MaestroToolContext,
  type OrqeaReader,
  type ProposeOutcome,
  type QueryValue,
  type ToolErrorCode,
  type ToolFailure,
  type ToolLevel,
} from "../../../packages/tools/src/maestro/index.js";

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

export type AgentTrigger = "chat" | "schedule" | "event";

export interface AgentDefinition {
  /** Minuscules sans accent (convention du cahier commun). */
  readonly id: string;
  /** Nom affiché, avec accents. */
  readonly name: string;
  readonly version: string;
  /** `auto` : résolu par Orqea (`resolveAiSource` : clé de l'utilisateur, sinon Orqea Auto). */
  readonly model: "auto" | (string & {});
  /** Modèle recommandé quand une clé Anthropic est disponible (le socle peut l'ignorer). */
  readonly recommendedModel?: string;
  /** Chemin du prompt système, relatif à `agent.ts`. */
  readonly systemPrompt: string;
  /** Noms des outils (outils partagés du socle et outils propres à l'agent). */
  readonly tools: readonly string[];
  readonly maxIterations: number;
  readonly triggers: readonly AgentTrigger[];
  /** Accès et coût (question ouverte du cahier : gratuit ou payant, tranché dans `plans.js`). */
  readonly billing?: { readonly quota: "plan_ai"; readonly requiresPaidPlan: boolean };
}

export function defineAgent<const T extends AgentDefinition>(def: T): T {
  if (!/^[a-z][a-z0-9-]*$/.test(def.id)) throw new Error(`Identifiant d'agent invalide : ${def.id}`);
  if (!Number.isInteger(def.maxIterations) || def.maxIterations < 1) throw new Error("maxIterations doit être un entier positif");
  if (new Set(def.tools).size !== def.tools.length) throw new Error("Outil cité deux fois");
  if (def.tools.includes("orqea_api")) throw new Error("orqea_api n'est jamais enregistré dans le Pod (SEC-04)");
  return Object.freeze(def);
}

// ---------------------------------------------------------------------------
// Contexte utilisateur et client Orqea
// ---------------------------------------------------------------------------

declare const userContextBrand: unique symbol;

/**
 * Contexte utilisateur : construit par la passerelle seule à partir du jeton `pod` (SEC-01),
 * immuable. Maestro ne lit jamais son contenu : il ne sert qu'à obtenir le client Orqea.
 */
export interface UserContext {
  readonly [userContextBrand]: true;
}

/** Ce que le socle passe au handler d'un outil (hypothèse d'après le cahier commun). */
export interface SocleToolRuntime {
  readonly user: UserContext;
  /** Client Orqea déjà lié au jeton de l'utilisateur. Maestro n'en garde que `get`. */
  readonly orqea: Pick<OrqeaReader, "get">;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/**
 * Ne laisse passer que `get`, même si le client du socle sait écrire : un outil Maestro ne
 * peut pas envoyer d'écriture à Orqea, propositions comprises.
 */
export function readOnly(client: Pick<OrqeaReader, "get">): OrqeaReader {
  return Object.freeze({ get: (path: string, query?: Readonly<Record<string, QueryValue>>) => client.get(path, query) });
}

/**
 * Client Orqea en lecture seule du mode autonome (tests, banc d'évaluation). Le jeton reste dans
 * la fermeture : il n'est ni renvoyé, ni journalisé, ni visible des outils.
 */
export function createOrqeaReader(opts: {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): OrqeaReader {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const base = opts.baseUrl.replace(/\/+$/, "");
  return Object.freeze({
    async get(path: string, query?: Readonly<Record<string, QueryValue>>): Promise<unknown> {
      if (!path.startsWith("/api/")) throw new Error(`Chemin Orqea inattendu : ${path}`);
      const url = new URL(base + path);
      for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${opts.token}`, Accept: "application/json", "X-Orqea-Agent": "maestro" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new OrqeaUnavailableError();
      }
      const text = await res.text().catch(() => "");
      let body: unknown = undefined;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        if (res.ok) throw new OrqeaUnavailableError("Réponse d'Orqea illisible");
      }
      if (!res.ok) {
        const code = typeof body === "object" && body !== null && typeof (body as { code?: unknown }).code === "string" ? (body as { code: string }).code : undefined;
        throw new OrqeaHttpError(res.status, code);
      }
      return body;
    },
  });
}

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------

/** Résultat d'un outil côté socle : une valeur pour le modèle, et une proposition à afficher le cas échéant. */
export type SocleToolResult =
  | { readonly kind: "result"; readonly forModel: unknown }
  | { readonly kind: "proposal"; readonly proposal: unknown; readonly forModel: unknown };

export interface SocleTool {
  readonly name: string;
  readonly description: string;
  readonly level: ToolLevel;
  readonly schema: z.ZodType;
  /** JSON Schema des arguments, tel que le modèle le voit. */
  readonly jsonSchema: Record<string, unknown>;
  readonly handler: (rawInput: unknown, runtime: SocleToolRuntime) => Promise<SocleToolResult>;
}

const INVALID_INPUT: Readonly<Record<string, ToolErrorCode>> = { propose_plan: "invalid_plan", propose_rule: "invalid_rule" };

export function toSocleTool(tool: AnyMaestroTool): SocleTool {
  return {
    name: tool.name,
    description: tool.description,
    level: tool.level,
    schema: tool.schema,
    jsonSchema: z.toJSONSchema(tool.schema, { io: "input" }) as Record<string, unknown>,
    async handler(rawInput, runtime) {
      const parsed = tool.schema.safeParse(rawInput);
      if (!parsed.success) {
        const failure: ToolFailure = {
          ok: false,
          error: INVALID_INPUT[tool.name] ?? "invalid_input",
          message: "Arguments invalides : corrigez les problèmes listés puis rappelez l'outil.",
          issues: schemaIssues(parsed.error, rawInput),
        };
        return { kind: "result", forModel: failure };
      }
      const ctx: MaestroToolContext = {
        orqea: readOnly(runtime.orqea),
        now: runtime.now ?? (() => new Date()),
        newId: runtime.newId ?? randomUUID,
      };
      const out = await (tool.handler as (input: unknown, ctx: MaestroToolContext) => Promise<unknown>)(parsed.data, ctx);
      if (tool.level === "propose") {
        const outcome = out as ProposeOutcome<unknown>;
        return outcome.kind === "proposal"
          ? { kind: "proposal", proposal: outcome.proposal, forModel: outcome.forModel }
          : { kind: "result", forModel: outcome.forModel };
      }
      return { kind: "result", forModel: out };
    },
  };
}

/** Outils propres à Maestro, au format (supposé) du registre du socle. */
export const maestroTools: ReadonlyMap<string, SocleTool> = new Map(MAESTRO_TOOLS.map((t) => [t.name, toSocleTool(t)]));
