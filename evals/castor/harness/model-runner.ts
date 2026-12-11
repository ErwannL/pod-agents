/**
 * Boucle modèle des evals : elle tient la place de `runAgent` du socle tant qu'il n'existe pas.
 * Même contrat que le socle : prompt système de Castor, outils au format neutre, plafond
 * d'itérations et de temps, `finalize()` à la fin. Chaque appel d'outil est enregistré pour le score.
 *
 * Appels au modèle : Messages API en streaming (`finalMessage()`), outils clients avec
 * `eager_input_streaming` ; chaque entrée est revalidée contre le schéma par `executeCastorTool`.
 * Pas de repli automatique sur un autre modèle en cas de refus : l'eval mesure le modèle choisi,
 * un refus est enregistré comme tel.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { CastorExecution } from "../../../agents/castor/execution.js";
import type { CastorToolResult, ExecutionEnd, SessionOutcome } from "../../../agents/castor/tools.js";
import type { Effort } from "./settings.js";

export interface ToolCallRecord {
  name: string;
  input: unknown;
  ok: boolean;
  code?: string;
}

export interface ModelRunResult {
  end: ExecutionEnd;
  iterations: number;
  toolCalls: ToolCallRecord[];
  finalText: string;
  usage: { inputTokens: number; outputTokens: number };
  outcome: SessionOutcome | null;
  error?: string;
}

export interface ModelRunOptions {
  client: Anthropic;
  model: string;
  effort: Effort;
  system: string;
  userMessage: string;
  execution: CastorExecution;
  maxIterations: number;
  timeoutMs: number;
  maxTokens: number;
}

function toolResultContent(result: CastorToolResult): string {
  return JSON.stringify(result.ok ? result.data : { error: result.error });
}

export async function runCastorWithModel(options: ModelRunOptions): Promise<ModelRunResult> {
  const { client, execution } = options;
  const tools: Anthropic.Tool[] = execution.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema as unknown as Anthropic.Tool.InputSchema,
    eager_input_streaming: true,
  }));
  const byName = new Map(execution.tools.map((tool) => [tool.name, tool]));
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: options.userMessage }];
  const toolCalls: ToolCallRecord[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  const deadline = Date.now() + options.timeoutMs;
  let end: ExecutionEnd = "max_iterations";
  let finalText = "";
  let iterations = 0;
  let jsonRetries = 0;
  let error: string | undefined;

  while (iterations < options.maxIterations) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      end = "timeout";
      break;
    }
    iterations += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let message: Anthropic.Message;
    try {
      const stream = client.messages.stream(
        {
          model: options.model,
          max_tokens: options.maxTokens,
          system: options.system,
          tools,
          messages,
          output_config: { effort: options.effort },
        },
        { signal: controller.signal },
      );
      message = await stream.finalMessage();
      jsonRetries = 0;
    } catch (caught) {
      if (controller.signal.aborted) {
        end = "timeout";
        break;
      }
      // Entrée d'outil illisible (flux interrompu) : on rejoue le tour, deux fois au plus.
      if (!(caught instanceof Anthropic.APIError) && jsonRetries < 2) {
        jsonRetries += 1;
        iterations -= 1;
        continue;
      }
      end = "error";
      error = caught instanceof Anthropic.APIError ? `API ${caught.status ?? "?"}` : "erreur du flux";
      break;
    } finally {
      clearTimeout(timer);
    }

    usage.inputTokens += message.usage.input_tokens;
    usage.outputTokens += message.usage.output_tokens;
    messages.push({ role: "assistant", content: message.content });
    const text = message.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    if (text) finalText = text;

    if (message.stop_reason === "refusal") {
      end = "refusal";
      break;
    }
    if (message.stop_reason === "max_tokens") {
      end = "max_tokens";
      break;
    }
    if (message.stop_reason === "pause_turn") continue;
    const toolUses = message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
    if (toolUses.length === 0) {
      end = "completed";
      break;
    }

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const toolUse of toolUses) {
      const tool = byName.get(toolUse.name);
      if (!tool) {
        toolCalls.push({ name: toolUse.name, input: toolUse.input, ok: false, code: "UNKNOWN_TOOL" });
        results.push({ type: "tool_result", tool_use_id: toolUse.id, is_error: true, content: `Outil inconnu : ${toolUse.name}` });
        continue;
      }
      const result = await tool.handler(toolUse.input);
      toolCalls.push(
        result.ok
          ? { name: toolUse.name, input: toolUse.input, ok: true }
          : { name: toolUse.name, input: toolUse.input, ok: false, code: result.error.code },
      );
      results.push({ type: "tool_result", tool_use_id: toolUse.id, is_error: !result.ok, content: toolResultContent(result) });
    }
    messages.push({ role: "user", content: results });
    if (iterations >= options.maxIterations) end = "max_iterations";
  }

  const outcome = await execution.finalize(end);
  const result: ModelRunResult = { end, iterations, toolCalls, finalText, usage, outcome };
  if (error) result.error = error;
  return result;
}
