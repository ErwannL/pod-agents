/**
 * Banc : fait tourner Maestro (agent déclaré, prompt, outils) dans la VRAIE boucle du socle
 * (`runAgent` de `@pod/core`), avec le registre du socle (`createDefaultRegistry().toolsetFor`,
 * comme la passerelle) et le vrai client Orqea, contre le faux Orqea HTTP du socle
 * (`evals/support/fakeOrqea.ts`) rempli avec les boards de démo (`socle-world.ts`).
 *
 * Le fournisseur de modèle est injecté : `createScriptedProvider` (sans réseau) pour la
 * plomberie, `createAnthropicProvider` pour les evals avec modèle. Aucune clé n'est lue ici.
 */
import { fileURLToPath } from "node:url";
import {
  OrqeaClient,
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
import { parseProposal, type Proposal } from "@pod/proposals";
import { createDefaultRegistry } from "@pod/tools";
import agent from "../../../agents/maestro/agent.ts";
import type { FakeOrqea } from "../../../agents/maestro/test/support/fake-orqea.ts";
import { NOW } from "../../../agents/maestro/test/support/harness.ts";
import { startFakeOrqea } from "../../support/fakeOrqea.ts";
import { toSocleWorld } from "./socle-world.ts";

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

/** Proposition montrée : son opération (`board.plan`, `rule.create`), son board et le corps de l'appel. */
export interface ShownProposal {
  readonly type: string;
  /** Board visé (chemin de l'appel ou `board.id` du corps) ; null si aucun. */
  readonly boardId: number | null;
  /** Corps de l'appel que le front enverra (`proposal.call.body`). */
  readonly value: Record<string, unknown>;
  readonly proposal: Proposal;
}

export interface Transcript {
  readonly message: string;
  readonly toolCalls: readonly ToolCallRecord[];
  /** Propositions validées par les outils : celles que l'utilisateur verrait. */
  readonly proposals: readonly ShownProposal[];
  /** Requêtes reçues par le faux Orqea pendant le run (méthode et chemin). */
  readonly orqeaRequests: readonly { readonly method: string; readonly path: string }[];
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

/** Board visé par une proposition : `/api/boards/:id/...` dans le chemin, sinon `board.id` du corps. */
function boardOf(p: Proposal): number | null {
  const m = /^\/api\/boards\/(\d+)(?:\/|$)/.exec(p.call.path);
  if (m) return Number(m[1]);
  const id = (p.call.body?.board as { id?: unknown } | undefined)?.id;
  return typeof id === "number" ? id : null;
}

export async function runMaestro(opts: RunMaestroOptions): Promise<Transcript> {
  const maestro = await loadMaestro();
  const server = await startFakeOrqea(toSocleWorld(opts.fake, NOW));
  try {
    const ctx = createUserContext({
      token: opts.token,
      user: { id: opts.userId, name: null, locale: opts.locale ?? "fr", timeZone: "Europe/Paris" },
      agentId: maestro.id,
    });
    const links = createLinkPolicy({ publicOrigin: "https://orqea.test" });
    const toolCalls: ToolCallRecord[] = [];
    const toolset = recording(
      createDefaultRegistry().toolsetFor(maestro, { orqea: new OrqeaClient({ baseUrl: server.url, timeoutMs: 10_000 }), links, now: () => NOW }),
      toolCalls,
    );
    const proposals: ShownProposal[] = [];
    const run = runAgent({
      agent: maestro,
      ctx,
      input: opts.message,
      toolset,
      model: { provider: opts.provider, model: opts.model ?? DEFAULT_EVAL_MODEL, ...(opts.effort ? { effort: opts.effort } : {}) },
      linkPolicy: links,
      now: () => NOW,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    let step: IteratorResult<AgentEvent, RunResult>;
    while (!(step = await run.next()).done) {
      const ev = step.value;
      if (ev.type === "proposal") {
        const proposal = parseProposal(ev.proposal);
        proposals.push({ type: proposal.operation, boardId: boardOf(proposal), value: proposal.call.body ?? {}, proposal });
      }
    }
    const r = step.value;
    return {
      message: opts.message,
      toolCalls,
      proposals,
      orqeaRequests: server.requests.map((q) => ({ method: q.method, path: q.path })),
      finalText: r.text,
      outcome: r.outcome,
      iterations: r.iterations,
      durationMs: r.durationMs,
      usage: r.usage,
      model: r.model,
    };
  } finally {
    await server.close();
  }
}
