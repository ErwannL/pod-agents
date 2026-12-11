/**
 * Banc de Castor : le vrai agent (`agents/castor`), les vrais outils du registre par défaut, le client
 * Orqea du socle branché sur le faux Orqea de Castor (`fetch` en mémoire), et `runAgent`.
 * Le modèle est injecté : aucun dans les tests (`call` appelle un outil comme le ferait le modèle),
 * scripté ou réel dans les evals (`runCastor`).
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OrqeaClient,
  createLinkPolicy,
  createMemoryLogger,
  loadAgent,
  runAgent,
  type AgentDefinition,
  type AgentEvent,
  type AgentToolset,
  type Delegation,
  type Effort,
  type LinkPolicy,
  type ModelProvider,
  type RunResult,
  type ToolOutcome,
  type Trigger,
  type UserContext,
} from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { parseProposal, type Proposal } from "@pod/proposals";
import { castor, createDefaultRegistry, type ToolRegistry } from "@pod/tools";
import { CASTOR_RESULT_LIMITS, defineCastor } from "../../../agents/castor/agent.ts";
import type { MockOrqea } from "../mock-orqea/index.ts";

export const CASTOR_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../agents/castor");
export const MOCK_ORQEA_URL = "http://orqea.mock";
export const PUBLIC_ORIGIN = "https://orqea.test";

/** Tous les outils de Castor (V1, V2, V3), quelle que soit la configuration. */
export const ALL_CASTOR_TOOLS: readonly string[] = castor.castorToolNames({ planFirst: true, ciRepair: true });

export interface ToolCallRecord {
  name: string;
  input: unknown;
  ok: boolean;
  outcome: ToolOutcome;
  /** Code d'erreur rendu au modèle (`PROTECTED_PATH`, `not_found`…), si l'appel a échoué. */
  code?: string;
  /** JSON tel que le modèle l'a reçu (après garde-fous). */
  content: string;
}

export interface CallResult {
  ok: boolean;
  outcome: ToolOutcome;
  data: Record<string, unknown>;
  code?: string;
  message?: string;
  proposal?: Proposal;
  content: string;
}

export interface CastorBenchOptions {
  mock: MockOrqea;
  /** Jeton présenté à Orqea (jeton `pod` de l'utilisateur, ou jeton de délégation). */
  token: string;
  /** Identifiant Orqea de l'utilisateur (le contexte ; jamais montré au modèle). */
  userId: string;
  trigger?: Trigger;
  delegation?: Delegation | null;
  /** Outils exposés ; par défaut tous ceux de Castor. */
  tools?: readonly string[];
  locale?: string;
  now?: () => Date;
}

export interface CastorBench {
  mock: MockOrqea;
  registry: ToolRegistry;
  orqea: OrqeaClient;
  links: LinkPolicy;
  logger: ReturnType<typeof createMemoryLogger>;
  ctx: UserContext;
  toolset: AgentToolset;
  /** Appels d'outils, dans l'ordre (par `call` ou par la boucle de l'agent). */
  toolCalls: ToolCallRecord[];
  /** Propositions produites (format `@pod/proposals`), dans l'ordre. */
  proposals: Proposal[];
  /** Appelle un outil comme le ferait le modèle. */
  call(name: string, input: unknown): Promise<CallResult>;
}

function parseContent(content: string): Record<string, unknown> {
  try {
    const value = JSON.parse(content) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
  } catch {
    return {};
  }
}

export function castorBench(options: CastorBenchOptions): CastorBench {
  const registry = createDefaultRegistry();
  const logger = createMemoryLogger();
  const orqea = new OrqeaClient({ baseUrl: MOCK_ORQEA_URL, fetch: options.mock.fetch, logger, timeoutMs: 10_000 });
  const links = createLinkPolicy({ publicOrigin: PUBLIC_ORIGIN });
  const base = registry.toolsetFor(
    { id: "castor", tools: options.tools ?? ALL_CASTOR_TOOLS, resultLimits: CASTOR_RESULT_LIMITS },
    { orqea, links, ...(options.now ? { now: options.now } : {}) },
  );
  const ctx = createUserContext({
    token: options.token,
    user: { id: options.userId, locale: options.locale ?? "fr", timeZone: "Europe/Paris" },
    agentId: "castor",
    trigger: options.trigger ?? "chat",
    delegation: options.delegation ?? null,
  });
  const toolCalls: ToolCallRecord[] = [];
  const proposals: Proposal[] = [];
  const toolset: AgentToolset = {
    specs: base.specs,
    activityLabel: (name, locale) => base.activityLabel(name, locale),
    execute: async (call, env) => {
      const result = await base.execute(call, env);
      const data = parseContent(result.content);
      const record: ToolCallRecord = { name: call.name, input: call.input, ok: !result.isError, outcome: result.outcome, content: result.content };
      if (result.isError && typeof data.error === "string") record.code = data.error;
      toolCalls.push(record);
      if (result.proposal !== undefined) proposals.push(parseProposal(result.proposal));
      return result;
    },
  };
  let counter = 0;
  return {
    mock: options.mock,
    registry,
    orqea,
    links,
    logger,
    ctx,
    toolset,
    toolCalls,
    proposals,
    async call(name, input) {
      counter += 1;
      const result = await toolset.execute(
        { callId: `call_${counter}`, name, input },
        { ctx, signal: new AbortController().signal, logger, timeoutMs: 30_000 },
      );
      const data = parseContent(result.content);
      const out: CallResult = { ok: !result.isError, outcome: result.outcome, data, content: result.content };
      if (result.isError) {
        if (typeof data.error === "string") out.code = data.error;
        if (typeof data.message === "string") out.message = data.message;
      }
      if (result.proposal !== undefined) out.proposal = parseProposal(result.proposal);
      return out;
    },
  };
}

export interface CastorRunOptions {
  provider: ModelProvider;
  model: string;
  effort?: Effort;
  /** Message de l'utilisateur, ou message d'amorce d'un événement (V3). */
  input: string;
  /** Déclaration de l'agent ; par défaut celle de l'environnement. */
  agent?: AgentDefinition;
  signal?: AbortSignal;
}

export interface CastorRun {
  text: string;
  events: AgentEvent[];
  result: RunResult;
}

/** Une exécution de Castor, comme la passerelle la lancerait (sans HTTP), sur les outils du banc. */
export async function runCastor(bench: CastorBench, options: CastorRunOptions): Promise<CastorRun> {
  const agent = await loadAgent(options.agent ?? defineCastor(), CASTOR_DIR);
  const run = runAgent({
    agent,
    ctx: bench.ctx,
    input: options.input,
    history: [],
    toolset: bench.toolset,
    model: { provider: options.provider, model: options.model, ...(options.effort ? { effort: options.effort } : {}) },
    linkPolicy: bench.links,
    logger: bench.logger,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const events: AgentEvent[] = [];
  for (;;) {
    const step = await run.next();
    if (step.done) return { text: step.value.text, events, result: step.value };
    events.push(step.value);
  }
}
