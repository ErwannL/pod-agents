/**
 * Banc : fait tourner Maestro (agent déclaré, prompt, outils) dans la VRAIE boucle du socle
 * (`runAgent` de `@pod/core`) contre le faux Orqea des tests.
 *
 * Le fournisseur de modèle est injecté : `createScriptedProvider` (sans réseau) pour la
 * plomberie, `createAnthropicProvider` pour les evals avec modèle. Aucune clé n'est lue ici.
 *
 * Écart avec la production : les lectures partagées du socle (`list_boards`…) sont remplacées par
 * des doublures (`shared-tool-doubles.ts`), et les outils Maestro lisent le faux Orqea par le
 * lecteur autonome de l'adaptateur (README, « Socle »).
 */
import { fileURLToPath } from "node:url";
import {
  createLinkPolicy,
  loadAgent,
  runAgent,
  type AgentEvent,
  type AgentToolset,
  type Effort,
  type LoadedAgent,
  type ModelProvider,
  type RunResult,
} from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import agent from "../../../agents/maestro/agent.ts";
import { createMaestroToolset, createOrqeaReader } from "../../../agents/maestro/src/socle.ts";
import type { FakeOrqea } from "../../../agents/maestro/test/support/fake-orqea.ts";
import { BASE_URL, NOW } from "../../../agents/maestro/test/support/harness.ts";
import { SHARED_TOOL_DOUBLES } from "./shared-tool-doubles.ts";

export const DEFAULT_EVAL_MODEL = agent.recommendedModel ?? "claude-opus-5-5";

/** Un appel d'outil tel que le modèle l'a demandé, et ce qu'il en est sorti. */
export interface ToolCallRecord {
  readonly name: string;
  readonly input: unknown;
  readonly outcome: string;
  readonly isError: boolean;
  /** Résultat vu par le modèle (JSON décodé). */
  readonly result: unknown;
  /** Proposition validée, montrée à l'utilisateur (sinon null). */
  readonly proposal: unknown;
}

export interface Transcript {
  readonly message: string;
  readonly toolCalls: readonly ToolCallRecord[];
  /** Propositions validées par les outils : celles que l'utilisateur verrait. */
  readonly proposals: readonly { readonly type: string; readonly value: Record<string, unknown> }[];
  /** Texte envoyé à l'utilisateur (filtré par le socle), messages d'arrêt compris. */
  readonly finalText: string;
  readonly outcome: RunResult["outcome"];
  readonly iterations: number;
  readonly durationMs: number;
  readonly usage: RunResult["usage"];
  readonly model: string;
}

let loaded: Promise<LoadedAgent> | null = null;
/** Maestro tel que la passerelle le charge (prompt lu depuis `prompt.md`). */
export function loadMaestro(): Promise<LoadedAgent> {
  loaded ??= loadAgent(agent, fileURLToPath(new URL("../../../agents/maestro/", import.meta.url)));
  return loaded;
}

/** Enregistre chaque appel d'outil (entrée comprise : la boucle ne la rend pas dans ses événements). */
function recording(inner: AgentToolset, sink: ToolCallRecord[]): AgentToolset {
  return {
    specs: inner.specs,
    activityLabel: (name, locale) => inner.activityLabel(name, locale),
    async execute(call, env) {
      const res = await inner.execute(call, env);
      let result: unknown = res.content;
      try {
        result = JSON.parse(res.content);
      } catch {
        // contenu non JSON : gardé tel quel
      }
      sink.push({ name: call.name, input: call.input, outcome: res.outcome, isError: res.isError, result, proposal: res.proposal ?? null });
      return res;
    },
  };
}

export interface RunMaestroOptions {
  readonly provider: ModelProvider;
  readonly fake: FakeOrqea;
  /** Jeton (faux) de l'utilisateur pour qui Maestro agit, et son id dans le faux Orqea. */
  readonly token: string;
  readonly userId: number;
  readonly message: string;
  readonly model?: string;
  readonly effort?: Effort;
  readonly locale?: string;
  readonly signal?: AbortSignal;
}

export async function runMaestro(opts: RunMaestroOptions): Promise<Transcript> {
  const maestro = await loadMaestro();
  const ctx = createUserContext({
    token: opts.token,
    user: { id: opts.userId, name: null, locale: opts.locale ?? "fr", timeZone: "Europe/Paris" },
    agentId: maestro.id,
  });
  let seq = 0;
  const toolCalls: ToolCallRecord[] = [];
  const toolset = recording(
    createMaestroToolset({
      toolNames: maestro.tools,
      readerFor: () => createOrqeaReader({ baseUrl: BASE_URL, token: opts.token, fetch: opts.fake.fetch }),
      extraTools: SHARED_TOOL_DOUBLES,
      now: () => NOW,
      newId: () => `eval-${++seq}`,
    }),
    toolCalls,
  );
  const proposals: { type: string; value: Record<string, unknown> }[] = [];
  const run = runAgent({
    agent: maestro,
    ctx,
    input: opts.message,
    toolset,
    model: { provider: opts.provider, model: opts.model ?? DEFAULT_EVAL_MODEL, ...(opts.effort ? { effort: opts.effort } : {}) },
    linkPolicy: createLinkPolicy({ publicOrigin: "https://orqea.test" }),
    now: () => NOW,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  let step: IteratorResult<AgentEvent, RunResult>;
  while (!(step = await run.next()).done) {
    const ev = step.value;
    if (ev.type === "proposal" && typeof ev.proposal === "object" && ev.proposal !== null) {
      const value = ev.proposal as Record<string, unknown>;
      proposals.push({ type: String(value.type), value });
    }
  }
  const r = step.value;
  return {
    message: opts.message,
    toolCalls,
    proposals,
    finalText: r.text,
    outcome: r.outcome,
    iterations: r.iterations,
    durationMs: r.durationMs,
    usage: r.usage,
    model: r.model,
  };
}
