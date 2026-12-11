/**
 * PROVISOIRE — boucle d'agent minimale pour les evals avec modèle, en attendant `runAgent`
 * du socle. Elle applique ce que le cahier demande au socle pour Écho : itérations
 * d'outils plafonnées (4), puis vérification de la sortie et une réécriture au plus, outils
 * désactivés. Le modèle ne voit jamais le jeton : seuls les résultats d'outils lui sont
 * renvoyés.
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { ToolCallRecord, ToolContext, ToolDefinition, ToolResult } from "../../../agents/echo/src/socle.js";
import { decideAfterVerification } from "../../../agents/echo/src/verification.js";
import { verifyEchoOutput, type VerificationResult } from "../../../agents/echo/src/verifier/index.js";

export type ModelMessage = Anthropic.Beta.Messages.BetaMessage;
export type ModelParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** Ce que la boucle attend d'un client de modèle (le SDK, ou un modèle scripté en test). */
export interface ModelClient {
  create(params: ModelParams): Promise<ModelMessage>;
}

export function anthropicModelClient(client: Anthropic): ModelClient {
  return { create: (params) => client.beta.messages.create(params) };
}

export interface EchoRunOptions {
  readonly model: string;
  readonly system: string;
  readonly userMessage: string;
  readonly tools: readonly ToolDefinition[];
  readonly ctx: ToolContext;
  readonly maxIterations: number;
  /** Repli côté serveur en cas de refus (recommandé pour les modèles 5.x). */
  readonly fallbacks?: boolean;
  readonly effort?: "low" | "medium" | "high" | "xhigh" | "max";
  readonly maxTokens?: number;
}

export interface EchoRunResult {
  readonly text: string;
  readonly toolCalls: readonly ToolCallRecord[];
  readonly iterations: number;
  readonly stopReason: string | null;
  readonly refused: boolean;
  readonly rewrites: number;
  readonly firstVerification: VerificationResult;
  readonly verification: VerificationResult;
}

function textOf(message: ModelMessage): string {
  return message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
}

function toolResultContent(result: ToolResult<unknown>): string {
  return JSON.stringify(result.ok ? result.data : { error: result.error });
}

export async function runEcho(client: ModelClient, options: EchoRunOptions): Promise<EchoRunResult> {
  const tools: Anthropic.Beta.Messages.BetaTool[] = options.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
  }));
  const base = {
    model: options.model,
    max_tokens: options.maxTokens ?? 16_000,
    system: options.system,
    tools,
    ...(options.fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    ...(options.effort ? { output_config: { effort: options.effort } } : {}),
  };
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: "user", content: options.userMessage }];
  const toolCalls: ToolCallRecord[] = [];
  let iterations = 0;
  let final: ModelMessage;

  for (;;) {
    const exhausted = iterations >= options.maxIterations;
    const response = await client.create({
      ...base,
      messages,
      ...(exhausted ? { tool_choice: { type: "none" as const } } : {}),
    });
    const uses = response.content.filter(
      (b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use",
    );
    if (response.stop_reason !== "tool_use" || uses.length === 0 || exhausted) {
      final = response;
      break;
    }
    iterations += 1;
    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
    for (const use of uses) {
      const tool = options.tools.find((t) => t.name === use.name);
      const ctx: ToolContext = { ...options.ctx, run: { agentId: "echo", trigger: "chat", toolCalls: [...toolCalls] } };
      const result: ToolResult<unknown> = tool
        ? await tool.handler(use.input, ctx)
        : { ok: false, error: { code: "invalid_argument", message: `Outil inconnu : ${use.name}` } };
      toolCalls.push({ tool: use.name, args: use.input, result });
      results.push({
        type: "tool_result",
        tool_use_id: use.id,
        content: toolResultContent(result),
        ...(result.ok ? {} : { is_error: true }),
      });
    }
    messages.push({ role: "user", content: results });
  }

  const refused = final.stop_reason === "refusal";
  const verify = (text: string): VerificationResult =>
    verifyEchoOutput({ text, toolCalls, publicOrigin: options.ctx.orqea.publicOrigin, requestText: options.userMessage });

  let text = textOf(final);
  const firstVerification = verify(text);
  let verification = firstVerification;
  let rewrites = 0;
  let stopReason = final.stop_reason;
  const decision = decideAfterVerification({ result: firstVerification, rewritesDone: 0, trigger: "chat" });
  if (decision.action === "rewrite" && !refused) {
    messages.push({ role: "assistant", content: final.content });
    messages.push({ role: "user", content: decision.instruction });
    const rewritten = await client.create({ ...base, messages, tool_choice: { type: "none" } });
    rewrites = 1;
    text = textOf(rewritten);
    verification = verify(text);
    stopReason = rewritten.stop_reason;
  }

  return { text, toolCalls, iterations, stopReason, refused, rewrites, firstVerification, verification };
}
