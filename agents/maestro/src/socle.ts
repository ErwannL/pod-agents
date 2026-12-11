/**
 * ─────────────────────────────────────────────────────────────────────────────────────────
 * ADAPTATEUR ENTRE MAESTRO ET LE SOCLE (`@pod/core`, `@pod/tools`, branche `feat/core-socle`).
 *
 * Ce qui vient déjà du vrai socle : `defineAgent` (dans `agent.ts`), `UserContext`, le contrat
 * `AgentToolset` de la boucle `runAgent`, la mise aux limites des résultats (`shapeToolResult`).
 *
 * Ce qui reste provisoire, faute de place dans le socle tel qu'il est (voir README, « Socle ») :
 *   1. Les routes que Maestro lit ne sont pas dans le catalogue `ORQEA_ROUTES` : le lecteur
 *      `OrqeaReader` du socle ne les atteint pas. `createOrqeaReader` ci-dessous est un lecteur GET
 *      autonome, pour les tests et le banc d'évaluation seulement (il prend un jeton en argument).
 *   2. Une proposition de `@pod/proposals` est UN appel HTTP ; un plan Maestro en compte plusieurs
 *      (créations, puis appels bulk groupés, puis annulation). `parseProposal` le refuserait : le
 *      registre du socle ne peut donc pas encore exécuter `propose_plan` / `propose_rule`.
 *   3. Les outils Maestro ne sont pas dans `createDefaultRegistry()` ni dans les sondes de
 *      `evals/isolation/probes.ts` (fichiers du socle).
 *
 * Quand le socle aura ces trois points, ce fichier se réduit à déclarer les outils avec
 * `defineTool` de `@pod/tools` ; les outils eux-mêmes (`packages/tools/src/maestro`) ne changent pas.
 * ─────────────────────────────────────────────────────────────────────────────────────────
 */
import { randomUUID } from "node:crypto";
import {
  DEFAULT_RESULT_LIMITS,
  shapeToolResult,
  type AgentToolset,
  type ResultLimits,
  type ToolExecutionResult,
  type ToolOutcome,
  type UserContext,
} from "@pod/core";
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
} from "../../../packages/tools/src/maestro/index.ts";

export type { UserContext };

// ---------------------------------------------------------------------------
// Client Orqea en lecture seule
// ---------------------------------------------------------------------------

/** Ce que le handler d'un outil reçoit de l'adaptateur. Aucune identité : elle est dans le client. */
export interface SocleToolRuntime {
  /** Client Orqea déjà lié au jeton de l'utilisateur. Maestro n'en garde que `get`. */
  readonly orqea: Pick<OrqeaReader, "get">;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/**
 * Ne laisse passer que `get`, même si le client fourni sait écrire : un outil Maestro ne peut
 * pas envoyer d'écriture à Orqea, propositions comprises.
 */
export function readOnly(client: Pick<OrqeaReader, "get">): OrqeaReader {
  return Object.freeze({ get: (path: string, query?: Readonly<Record<string, QueryValue>>) => client.get(path, query) });
}

/**
 * Lecteur GET autonome (tests, banc d'évaluation). Le jeton reste dans la fermeture : il n'est ni
 * renvoyé, ni journalisé, ni visible des outils. En production, il sera remplacé par le lecteur
 * du socle dès que le catalogue `ORQEA_ROUTES` portera les routes de `ROUTES` (README, « Socle »).
 */
export function createOrqeaReader(opts: { baseUrl: string; token: string; fetch?: typeof fetch; timeoutMs?: number }): OrqeaReader {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const base = opts.baseUrl.replace(/\/+$/, "");
  return Object.freeze({
    async get(path: string, query?: Readonly<Record<string, QueryValue>>): Promise<unknown> {
      if (!path.startsWith("/api/") || path.includes("..")) throw new Error(`Chemin Orqea inattendu : ${path}`);
      const url = new URL(base + path);
      for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${opts.token}`, Accept: "application/json", "X-Orqea-Agent": "maestro" },
          redirect: "error",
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

/** Résultat d'un outil : une valeur pour le modèle, et une proposition à afficher le cas échéant. */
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
  /** Libellé de l'indicateur d'activité, comme `activity` d'un outil du socle. */
  readonly activity: { readonly fr: string; readonly en: string };
  readonly handler: (rawInput: unknown, runtime: SocleToolRuntime) => Promise<SocleToolResult>;
}

const INVALID_INPUT: Readonly<Record<string, ToolErrorCode>> = { propose_plan: "invalid_plan", propose_rule: "invalid_rule" };

const ACTIVITY: Readonly<Record<string, { fr: string; en: string }>> = {
  list_board_cards: { fr: "lit les cartes du board…", en: "is reading the board's cards…" },
  list_members: { fr: "lit les membres du board…", en: "is reading the board's members…" },
  get_workload: { fr: "mesure la charge de l'équipe…", en: "is measuring the team's workload…" },
  propose_plan: { fr: "prépare un plan…", en: "is drafting a plan…" },
  propose_rule: { fr: "prépare une règle…", en: "is drafting a rule…" },
};

/** Schéma JSON montré au modèle (même forme que `jsonSchemaOf` du socle : sans `$schema`). */
function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function toSocleTool(tool: AnyMaestroTool): SocleTool {
  return {
    name: tool.name,
    description: tool.description,
    level: tool.level,
    schema: tool.schema,
    jsonSchema: jsonSchemaFor(tool.schema),
    activity: ACTIVITY[tool.name] ?? { fr: "consulte Orqea…", en: "is looking it up…" },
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

/** Outils propres à Maestro, au format de l'adaptateur. */
export const maestroTools: ReadonlyMap<string, SocleTool> = new Map(MAESTRO_TOOLS.map((t) => [t.name, toSocleTool(t)]));

// ---------------------------------------------------------------------------
// Jeu d'outils pour la boucle du socle (`runAgent`)
// ---------------------------------------------------------------------------

const OUTCOME_BY_ERROR: Readonly<Partial<Record<ToolErrorCode, ToolOutcome>>> = {
  not_found: "not_found",
  encrypted_board: "not_found",
  unauthorized: "unauthorized",
  orqea_unavailable: "unavailable",
  invalid_input: "invalid_input",
  invalid_plan: "invalid_input",
  invalid_rule: "invalid_input",
};

function failureCode(forModel: unknown): ToolErrorCode | null {
  if (typeof forModel !== "object" || forModel === null) return null;
  const f = forModel as { ok?: unknown; error?: unknown };
  return f.ok === false && typeof f.error === "string" ? (f.error as ToolErrorCode) : null;
}

export interface MaestroToolsetOptions {
  /** Noms des outils exposés, dans l'ordre de `agent.tools`. */
  readonly toolNames: readonly string[];
  /** Lecteur Orqea de l'utilisateur du contexte (lié à son jeton, jamais au modèle). */
  readonly readerFor: (ctx: UserContext) => Pick<OrqeaReader, "get">;
  /**
   * Outils hors Maestro au même format (ex. doublures des lectures partagées du banc).
   * En production, les lectures partagées viendront du registre du socle.
   */
  readonly extraTools?: readonly SocleTool[];
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly resultLimits?: Partial<ResultLimits>;
}

/**
 * `AgentToolset` du socle pour Maestro : mêmes garanties que `ToolRegistry.toolsetFor`
 * (outils déclarés seulement, délégation respectée, résultats mis aux limites, proposition
 * remontée à la boucle qui émet l'événement `proposal`). Rien n'écrit dans Orqea.
 */
export function createMaestroToolset(opts: MaestroToolsetOptions): AgentToolset {
  const available = new Map<string, SocleTool>([...(opts.extraTools ?? []).map((t) => [t.name, t] as const), ...maestroTools]);
  const tools = opts.toolNames.map((name) => {
    const t = available.get(name);
    if (!t) throw new Error(`Outil inconnu pour Maestro : ${name}.`);
    return t;
  });
  const byName = new Map(tools.map((t) => [t.name, t]));
  const limits: ResultLimits = { ...DEFAULT_RESULT_LIMITS, ...(opts.resultLimits ?? {}) };
  const shaped = (payload: unknown, outcome: ToolOutcome, isError: boolean, proposal?: unknown): ToolExecutionResult => {
    const s = shapeToolResult(payload, limits);
    return { content: s.json, isError, outcome, items: s.items, truncated: s.truncated, ...(proposal !== undefined ? { proposal } : {}) };
  };
  return {
    specs: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.jsonSchema })),
    activityLabel: (name, locale) => {
      const a = byName.get(name)?.activity;
      if (!a) return locale === "en" ? "is looking it up…" : "consulte Orqea…";
      return locale === "en" ? a.en : a.fr;
    },
    async execute(call, env) {
      const tool = byName.get(call.name);
      if (!tool) return shaped({ ok: false, error: "unknown_tool", message: `Outil inconnu : ${call.name}.` }, "unknown_tool", true);
      const delegation = env.ctx.delegation;
      if (delegation && !delegation.tools.includes(tool.name)) {
        return shaped({ ok: false, error: "not_allowed", message: "Cet outil n'est pas couvert par la délégation." }, "denied", true);
      }
      const boardId = typeof call.input === "object" && call.input !== null ? (call.input as { boardId?: unknown }).boardId : undefined;
      if (delegation && boardId !== undefined && !delegation.boardIds.includes(String(boardId))) {
        return shaped({ ok: false, error: "not_found", message: "Introuvable (ou inaccessible pour vous)." }, "not_found", true);
      }
      try {
        const out = await tool.handler(call.input ?? {}, {
          orqea: opts.readerFor(env.ctx),
          ...(opts.now ? { now: opts.now } : {}),
          ...(opts.newId ? { newId: opts.newId } : {}),
        });
        const code = failureCode(out.forModel);
        if (code !== null) return shaped(out.forModel, OUTCOME_BY_ERROR[code] ?? "error", true);
        return out.kind === "proposal" ? shaped(out.forModel, "ok", false, out.proposal) : shaped(out.forModel, "ok", false);
      } catch (err) {
        env.logger.error("tool.crash", { tool: tool.name, errorName: err instanceof Error ? err.name : "unknown" });
        return shaped({ ok: false, error: "internal", message: "Erreur interne de l'outil." }, "error", true);
      }
    },
  };
}
