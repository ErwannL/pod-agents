// Fournisseur de modèle scripté, sans réseau : pour les tests du socle et des agents.
// Chaque tour est une fonction qui reçoit la requête (transcription neutre) et renvoie le texte à
// diffuser et les appels d'outils. Exporté par `@pod/core` pour les tests des autres paquets.

import { ModelError } from "../errors.ts";
import type {
  ModelProvider,
  ModelSession,
  ModelTurn,
  ModelTurnStream,
  SessionOptions,
  StopReason,
  ToolCall,
  ToolResultForModel,
} from "./types.ts";

export interface ScriptedTurn {
  /** Texte, diffusé par fragments (un fragment par élément). */
  text?: string | string[];
  toolCalls?: Array<Omit<ToolCall, "id"> & { id?: string }>;
  stopReason?: StopReason;
  usage?: { inputTokens?: number; outputTokens?: number };
  /** Attente avant la réponse (ms), pour tester les délais. */
  delayMs?: number;
  /** Lève cette erreur au lieu de répondre. */
  error?: ModelError;
}

export interface ScriptedRequest {
  options: SessionOptions;
  /** Résultats d'outils reçus depuis le début de la session, dans l'ordre. */
  toolResults: ToolResultForModel[];
  turnIndex: number;
}

export type ScriptStep = ScriptedTurn | ((req: ScriptedRequest) => ScriptedTurn);

export interface ScriptedProvider extends ModelProvider {
  /** Requêtes reçues (pour les assertions). */
  readonly requests: ScriptedRequest[];
}

export function createScriptedProvider(steps: ScriptStep[] | ((req: ScriptedRequest) => ScriptedTurn)): ScriptedProvider {
  const requests: ScriptedRequest[] = [];
  let globalTurn = 0;
  const provider: ScriptedProvider = {
    id: "scripted",
    requests,
    createSession(options: SessionOptions): ModelSession {
      const toolResults: ToolResultForModel[] = [];
      return {
        next(signal: AbortSignal): ModelTurnStream {
          const req: ScriptedRequest = { options, toolResults: [...toolResults], turnIndex: globalTurn };
          requests.push(req);
          const step = typeof steps === "function" ? steps : steps[globalTurn];
          globalTurn++;
          const turn: ScriptedTurn =
            step === undefined ? { text: "", stopReason: "end" } : typeof step === "function" ? step(req) : step;
          const chunks = turn.text === undefined ? [] : Array.isArray(turn.text) ? turn.text : [turn.text];
          const toolCalls: ToolCall[] = (turn.toolCalls ?? []).map((c, i) => ({
            id: c.id ?? `call_${req.turnIndex}_${i}`,
            name: c.name,
            input: c.input,
          }));
          const result: ModelTurn = {
            text: chunks.join(""),
            toolCalls,
            stopReason: turn.stopReason ?? (toolCalls.length > 0 ? "tool_use" : "end"),
            usage: {
              inputTokens: turn.usage?.inputTokens ?? 100,
              outputTokens: turn.usage?.outputTokens ?? 20,
              cacheReadTokens: 0,
            },
            model: options.model,
          };
          const wait = async () => {
            if (turn.delayMs) await sleep(turn.delayMs, signal);
            if (signal.aborted) throw new ModelError("aborted", "Requête annulée.");
            if (turn.error) throw turn.error;
          };
          let waited: Promise<void> | null = null;
          return {
            [Symbol.asyncIterator]: async function* () {
              await (waited ??= wait());
              for (const c of chunks) {
                if (signal.aborted) throw new ModelError("aborted", "Requête annulée.");
                yield { type: "text" as const, text: c };
              }
            },
            final: async () => {
              await (waited ??= wait());
              return result;
            },
          };
        },
        addToolResults(results: ToolResultForModel[]) {
          toolResults.push(...results);
        },
      };
    },
  };
  return provider;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}
