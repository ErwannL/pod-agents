// Banc d'essai de Kéa : le vrai agent (`agents/kea`), les vrais outils du socle et le faux Orqea
// chargé du board de démo. Le modèle est injecté : scripté dans les tests (`agents/kea/test/`),
// réel dans les evals (`*.eval.ts`).

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OrqeaClient,
  createLinkPolicy,
  loadAgent,
  nullLogger,
  runAgent,
  type AgentEvent,
  type AgentToolset,
  type Effort,
  type HistoryMessage,
  type LinkPolicy,
  type LoadedAgent,
  type ModelProvider,
  type RunResult,
  type ToolOutcome,
} from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { createDefaultRegistry, type ToolRegistry } from "@pod/tools";
import kea from "../../agents/kea/agent.ts";
import { startFakeOrqea, type FakeOrqea, type FakeWorld } from "../support/fakeOrqea.ts";
import { DEMO_NOW, DEMO_PUBLIC_ORIGIN, DEMO_TIME_ZONE, DEMO_TOKENS, USERS, demoWorld } from "./fixtures/demoWorld.ts";

export const KEA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../agents/kea");

export interface KeaEnvironment {
  fake: FakeOrqea;
  agent: LoadedAgent;
  registry: ToolRegistry;
  orqea: OrqeaClient;
  links: LinkPolicy;
  close(): Promise<void>;
}

export async function startKeaEnvironment(world: FakeWorld = demoWorld()): Promise<KeaEnvironment> {
  const fake = await startFakeOrqea(world);
  const agent = await loadAgent(kea, KEA_DIR);
  return {
    fake,
    agent,
    registry: createDefaultRegistry(),
    orqea: new OrqeaClient({ baseUrl: fake.url, timeoutMs: 5_000 }),
    links: createLinkPolicy({ publicOrigin: DEMO_PUBLIC_ORIGIN }),
    close: () => fake.close(),
  };
}

export interface RecordedToolCall {
  name: string;
  input: unknown;
  outcome: ToolOutcome;
  isError: boolean;
  /** JSON tel que le modèle l'a reçu (après garde-fous). */
  content: string;
}

export interface KeaRun {
  /** Réponse envoyée à l'utilisateur, après le filtre de sortie (liens, images). */
  text: string;
  events: AgentEvent[];
  toolCalls: RecordedToolCall[];
  result: RunResult;
}

export interface AskOptions {
  provider: ModelProvider;
  model: string;
  question: string;
  effort?: Effort;
  history?: HistoryMessage[];
  /** Jeton `pod` (Camille par défaut). */
  token?: string;
  userId?: number;
  locale?: string;
  now?: Date;
  signal?: AbortSignal;
}

/** Une question posée à Kéa, comme la passerelle le ferait (sans HTTP). */
export async function askKea(env: KeaEnvironment, options: AskOptions): Promise<KeaRun> {
  const now = options.now ?? DEMO_NOW;
  const toolCalls: RecordedToolCall[] = [];
  const base = env.registry.toolsetFor(env.agent, { orqea: env.orqea, links: env.links, now: () => now });
  const toolset: AgentToolset = {
    specs: base.specs,
    activityLabel: (name, locale) => base.activityLabel(name, locale),
    execute: async (call, execEnv) => {
      const r = await base.execute(call, execEnv);
      toolCalls.push({ name: call.name, input: call.input, outcome: r.outcome, isError: r.isError, content: r.content });
      return r;
    },
  };
  const ctx = createUserContext({
    token: options.token ?? DEMO_TOKENS.camille,
    user: { id: options.userId ?? USERS.camille, name: "camille", locale: options.locale ?? "fr", timeZone: DEMO_TIME_ZONE, plan: "pro" },
    agentId: env.agent.id,
  });
  const events: AgentEvent[] = [];
  const run = runAgent({
    agent: env.agent,
    ctx,
    input: options.question,
    history: options.history ?? [],
    toolset,
    model: { provider: options.provider, model: options.model, ...(options.effort ? { effort: options.effort } : {}) },
    linkPolicy: env.links,
    logger: nullLogger,
    now: () => now,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  for (;;) {
    const step = await run.next();
    if (step.done) return { text: step.value.text, events, toolCalls, result: step.value };
    events.push(step.value);
  }
}
