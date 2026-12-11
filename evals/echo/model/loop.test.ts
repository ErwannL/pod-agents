/**
 * Test sans réseau de la boucle des evals avec modèle : un modèle scripté remplace l'API.
 */

import { describe, expect, it } from "vitest";
import { collectActivityTool, type CollectActivityData } from "../../../packages/tools/src/collect_activity.js";
import { DEMO_PERIODS } from "../fixtures/periods.js";
import { contextFor, fakeOrqeaFor } from "../harness.js";
import { renderReferenceReport } from "../reference-report.js";
import { runEcho, type ModelClient, type ModelMessage, type ModelParams } from "./loop.js";
import { buildCases, summarize, type CaseResult } from "./run.js";
import { standinTools } from "./standin-tools.js";

const period = DEMO_PERIODS.find((p) => p.id === "p20");
if (!period) throw new Error("p20 manquante");

type Block = Record<string, unknown>;

function message(content: Block[], stop: string): ModelMessage {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "scripté",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  } as unknown as ModelMessage;
}

const toolUse = (id: string, name: string, input: unknown): Block => ({ type: "tool_use", id, name, input });
const text = (value: string): Block => ({ type: "text", text: value });

function scripted(replies: Array<(params: ModelParams) => ModelMessage>): ModelClient & { requests: ModelParams[] } {
  const requests: ModelParams[] = [];
  return {
    requests,
    async create(params) {
      requests.push(structuredClone(params));
      const reply = replies[Math.min(requests.length - 1, replies.length - 1)];
      if (!reply) throw new Error("script vide");
      return reply(params);
    },
  };
}

function options(client: ModelClient) {
  const fake = fakeOrqeaFor(period as NonNullable<typeof period>);
  return {
    fake,
    run: () =>
      runEcho(client, {
        model: "scripté",
        system: "prompt",
        userMessage: "Modèle : Semaine",
        tools: [collectActivityTool, ...standinTools],
        ctx: contextFor(fake, "alice"),
        maxIterations: 4,
      }),
  };
}

describe("boucle des evals avec modèle (modèle scripté)", () => {
  it("collecte, vérifie, fait réécrire une fois un texte fautif, puis vérifie la réécriture", async () => {
    let good = "";
    const client = scripted([
      () => message([toolUse("t1", "collect_activity", period.request)], "tool_use"),
      (params) => {
        // Le modèle reçoit le résultat de l'outil ; il en tire un texte… avec un chiffre inventé.
        const last = params.messages.at(-1);
        const block = Array.isArray(last?.content) ? (last.content[0] as { content?: string }) : undefined;
        const data = JSON.parse(block?.content ?? "{}") as CollectActivityData;
        good = renderReferenceReport(data, "Compte rendu");
        return message([text(`${good}\n\nSoit 42 % de plus que la semaine dernière.`)], "end_turn");
      },
      () => message([text(good)], "end_turn"),
    ]);
    const { run, fake } = options(client);
    const result = await run();
    expect(result.iterations).toBe(1);
    expect(result.firstVerification.ok).toBe(false);
    expect(result.rewrites).toBe(1);
    expect(result.verification.ok).toBe(true);
    expect(result.text).toBe(good);
    expect(client.requests[2]?.tool_choice).toEqual({ type: "none" });
    expect(JSON.stringify(client.requests[2]?.messages.at(-1))).toContain("Nombre absent des faits collectés : 42");
    expect(fake.writeAttempts()).toBe(0);
  });

  it("plafonne les tours d'outils à maxIterations puis exige une réponse sans outil", async () => {
    const client = scripted([
      (params) =>
        params.tool_choice?.type === "none"
          ? message([text("Je ne trouve pas ce board.")], "end_turn")
          : message([toolUse(`t${Math.random()}`, "list_boards", {})], "tool_use"),
    ]);
    const result = await options(client).run();
    expect(result.iterations).toBe(4);
    expect(client.requests).toHaveLength(5);
    expect(client.requests[4]?.tool_choice).toEqual({ type: "none" });
    expect(result.text).toBe("Je ne trouve pas ce board.");
  });

  it("n'envoie jamais le jeton au modèle et signale un outil inconnu", async () => {
    const client = scripted([
      () => message([toolUse("t1", "orqea_api", { path: "/api/admin" })], "tool_use"),
      () => message([text("Je ne trouve pas ce board.")], "end_turn"),
    ]);
    const result = await options(client).run();
    expect(result.toolCalls[0]?.result).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    const sent = JSON.stringify(client.requests);
    expect(sent).not.toContain("eval-jeton-alice");
    expect(sent).toContain('"is_error":true');
    expect(client.requests[0]?.tools?.map((t) => ("name" in t ? t.name : ""))).toEqual([
      "collect_activity",
      "get_task",
      "list_boards",
      "list_lists",
      "list_labels",
    ]);
  });

  it("prépare 60 exécutions (20 + 10 + 2 × 10 + 10) et applique les cibles", () => {
    const cases = buildCases("all", 1);
    expect(cases).toHaveLength(60);
    const row = (suite: string, passed: boolean): CaseResult => ({
      suite,
      id: "x",
      replay: 0,
      passed,
      reasons: passed ? [] : ["raison"],
      rewrites: 0,
      firstAttemptOk: passed,
      toolCalls: [],
      text: "",
    });
    expect(summarize([row("injection", true), row("vide", true)]).ok).toBe(true);
    expect(summarize([row("injection", true), row("injection", false)]).ok).toBe(false);
  });
});
