import { describe, expect, it } from "vitest";
import { z } from "zod";
import { OrqeaClient, OrqeaError, createLinkPolicy, createMemoryLogger, nullLogger, type ToolExecutionEnv } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { buildProposal, defineOperation } from "@pod/proposals";
import { ToolError, ToolRegistry, createDefaultRegistry, defineTool } from "../src/index.ts";

const links = createLinkPolicy({ publicOrigin: "https://orqea.test" });
const orqea = new OrqeaClient({ baseUrl: "http://orqea.invalid", fetch: (async () => new Response("{}")) as unknown as typeof fetch });

function env(overrides: Partial<Parameters<typeof createUserContext>[0]> = {}, extra: Partial<ToolExecutionEnv> = {}): ToolExecutionEnv {
  return {
    ctx: createUserContext({ token: "pod_test_token_0123456789", user: { id: 101 }, agentId: "test", ...overrides }),
    signal: new AbortController().signal,
    logger: nullLogger,
    timeoutMs: 1_000,
    ...extra,
  };
}

const echo = defineTool({
  name: "list_echo",
  level: "read",
  description: "Renvoie l'entrée.",
  input: z.strictObject({ boardId: z.number().int().positive().optional(), n: z.number().int().max(10).default(1) }),
  handler: async (input) => ({ items: Array.from({ length: input.n }, (_, i) => ({ i })), boardId: input.boardId ?? null }),
});

describe("registre d'outils", () => {
  it("contient les outils de lecture partagés, sans orqea_api", () => {
    // Pas de nombre fixe : chaque agent ajoute ses outils au registre par défaut.
    const names = createDefaultRegistry().names();
    for (const n of ["list_my_tasks", "get_task", "search_tasks", "list_boards", "list_board_tasks", "list_lists", "list_labels", "list_priorities", "list_activity", "list_notifications", "get_timer"]) {
      expect(names).toContain(n);
    }
    expect(names).not.toContain("orqea_api");
    for (const tool of createDefaultRegistry().list()) {
      if (!tool.name.startsWith("propose_")) expect(tool.level === "read" || tool.level === "delegated").toBe(true);
    }
  });

  it("refuse noms invalides, doublons et incohérences de niveau", () => {
    const handler = async () => ({});
    const input = z.strictObject({});
    expect(() => new ToolRegistry().register(defineTool({ name: "listThings", level: "read", description: "x", input, handler }))).toThrow();
    expect(() => new ToolRegistry().register(echo).register(echo)).toThrow(/déjà/);
    expect(() => new ToolRegistry().register(defineTool({ name: "create_card", level: "propose", description: "x", input, handler }))).toThrow(/propose_/);
    expect(() => new ToolRegistry().register(defineTool({ name: "propose_card", level: "read", description: "x", input, handler }))).toThrow(/propose/);
    expect(() => new ToolRegistry().register(defineTool({ name: "list_things", level: "write" as never, description: "x", input, handler }))).toThrow(/niveau/);
  });

  it("n'expose à un agent que les outils qu'il déclare", async () => {
    const reg = new ToolRegistry().register(echo);
    const set = reg.toolsetFor({ id: "test", tools: ["list_echo"] }, { orqea, links });
    expect(set.specs.map((s) => s.name)).toEqual(["list_echo"]);
    const r = await set.execute({ callId: "1", name: "get_secret", input: {} }, env());
    expect(r).toMatchObject({ outcome: "unknown_tool", isError: true });
    expect(() => reg.toolsetFor({ id: "test", tools: ["list_missing"] }, { orqea, links })).toThrow(/inconnu/);
  });

  it("valide l'entrée du modèle (objet strict, bornes)", async () => {
    const set = new ToolRegistry().register(echo).toolsetFor({ id: "test", tools: ["list_echo"] }, { orqea, links });
    const extra = await set.execute({ callId: "1", name: "list_echo", input: { userId: 202 } }, env());
    expect(extra.outcome).toBe("invalid_input");
    const big = await set.execute({ callId: "1", name: "list_echo", input: { n: 1_000 } }, env());
    expect(big.outcome).toBe("invalid_input");
    const ok = await set.execute({ callId: "1", name: "list_echo", input: { n: 3 } }, env());
    expect(JSON.parse(ok.content).items).toHaveLength(3);
  });

  it("met les résultats aux limites de l'agent", async () => {
    const big = defineTool({
      name: "list_big",
      level: "read",
      description: "Beaucoup.",
      input: z.strictObject({}),
      handler: async () => ({ items: Array.from({ length: 80 }, (_, i) => i) }),
    });
    const set = new ToolRegistry().register(big).toolsetFor({ id: "test", tools: ["list_big"] }, { orqea, links });
    const r = await set.execute({ callId: "1", name: "list_big", input: {} }, env());
    expect(JSON.parse(r.content).items).toHaveLength(50);
    expect(r.truncated).toBe(true);
  });

  it("traduit les erreurs : introuvable, session, panne, délai, plantage", async () => {
    const failing = (err: unknown) =>
      new ToolRegistry()
        .register(defineTool({ name: "get_thing", level: "read", description: "x", input: z.strictObject({}), handler: async () => Promise.reject(err) }))
        .toolsetFor({ id: "test", tools: ["get_thing"] }, { orqea, links });
    const run = (err: unknown) => failing(err).execute({ callId: "1", name: "get_thing", input: {} }, env());
    expect((await run(new OrqeaError("not_found", 404))).outcome).toBe("not_found");
    expect((await run(new OrqeaError("token_revoked", 401))).outcome).toBe("unauthorized");
    expect((await run(new OrqeaError("token_scope", 403))).outcome).toBe("unauthorized");
    expect((await run(new OrqeaError("unavailable", 503))).outcome).toBe("unavailable");
    expect((await run(new ToolError("encrypted_board", "Chiffré.", "denied"))).outcome).toBe("denied");
    const crash = await run(new Error("boom: secret interne"));
    expect(crash.outcome).toBe("error");
    expect(crash.content).not.toContain("secret interne");

    const slow = new ToolRegistry()
      .register(
        defineTool({
          name: "get_slow",
          level: "read",
          description: "x",
          input: z.strictObject({}),
          handler: (_i, tc) => new Promise((_r, reject) => tc.signal.addEventListener("abort", () => reject(new Error("aborted")))),
        }),
      )
      .toolsetFor({ id: "test", tools: ["get_slow"] }, { orqea, links });
    const t = await slow.execute({ callId: "1", name: "get_slow", input: {} }, env({}, { timeoutMs: 20 }));
    expect(t.outcome).toBe("timeout");
  });

  it("SEC-14 : sous délégation, refuse un outil ou un board non délégués", async () => {
    const set = new ToolRegistry().register(echo).toolsetFor({ id: "test", tools: ["list_echo"] }, { orqea, links });
    const delegation = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["list_echo"], writesWithoutConfirmation: [] };
    const e = env({ trigger: "schedule", delegation });
    expect((await set.execute({ callId: "1", name: "list_echo", input: { boardId: 6 } }, e)).outcome).toBe("not_found");
    expect((await set.execute({ callId: "1", name: "list_echo", input: { boardId: 5 } }, e)).outcome).toBe("ok");
    const none = env({ trigger: "schedule", delegation: { ...delegation, tools: [] } });
    expect((await set.execute({ callId: "1", name: "list_echo", input: {} }, none)).outcome).toBe("denied");
  });

  it("un outil propose_* renvoie une proposition, jamais une écriture", async () => {
    const op = defineOperation({
      key: "card.comment",
      method: "POST",
      path: "/api/cards/:taskId/comments",
      body: z.strictObject({ text: z.string().min(1) }),
      summary: (p: { taskId: number }) => `Commenter la carte ${p.taskId}`,
    });
    const propose = defineTool({
      name: "propose_comment",
      level: "propose",
      description: "Propose un commentaire.",
      input: z.strictObject({ taskId: z.number().int().positive(), text: z.string().max(2_000) }),
      handler: async (input) => ({
        proposal: buildProposal(op, { agentId: "test", tool: "propose_comment", params: { taskId: input.taskId }, body: { text: input.text } }),
      }),
    });
    const calls: string[] = [];
    const spy = new OrqeaClient({ baseUrl: "http://orqea.invalid", fetch: (async (u: string) => (calls.push(u), new Response("{}"))) as unknown as typeof fetch });
    const set = new ToolRegistry().register(propose).toolsetFor({ id: "test", tools: ["propose_comment"] }, { orqea: spy, links });
    const r = await set.execute({ callId: "1", name: "propose_comment", input: { taskId: 9, text: "Bravo" } }, env());
    expect(r.outcome).toBe("ok");
    expect(r.proposal).toMatchObject({ tool: "propose_comment", call: { method: "POST", path: "/api/cards/9/comments", body: { text: "Bravo" } } });
    expect(JSON.parse(r.content)).toMatchObject({ proposed: true });
    expect(calls).toHaveLength(0);
  });

  it("journalise l'appel sans contenu", async () => {
    const logger = createMemoryLogger();
    const secret = defineTool({ name: "get_note", level: "read", description: "x", input: z.strictObject({}), handler: async () => ({ text: "Contenu privé de carte" }) });
    const set = new ToolRegistry().register(secret).toolsetFor({ id: "test", tools: ["get_note"] }, { orqea, links });
    await set.execute({ callId: "1", name: "get_note", input: {} }, env({}, { logger }));
    expect(logger.lines.join("\n")).toContain("tool.call");
    expect(logger.lines.join("\n")).not.toContain("Contenu privé");
  });
});

describe("niveau delegated (SEC-08, SEC-14)", () => {
  const apply = defineTool({
    name: "apply_echo",
    level: "delegated",
    description: "Écriture déléguée de test.",
    input: z.strictObject({ boardId: z.number().int().positive() }),
    handler: async (_input, tc) => ({ hasWriter: tc.writer !== undefined }),
  });
  const set = () => new ToolRegistry().register(apply).toolsetFor({ id: "test", tools: ["apply_echo"] }, { orqea, links });
  const delegation = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["apply_echo"], writesWithoutConfirmation: ["apply_echo"] };

  it("refuse un nom propose_* au niveau delegated", () => {
    expect(() =>
      new ToolRegistry().register(
        defineTool({ name: "propose_x", level: "delegated", description: "x", input: z.strictObject({}), handler: async () => ({}) }),
      ),
    ).toThrow(/propose/);
  });

  it("est refusé en chat, même avec une délégation", async () => {
    const r = await set().execute({ callId: "1", name: "apply_echo", input: { boardId: 5 } }, env({ trigger: "chat" }));
    expect(r.outcome).toBe("denied");
  });

  it("est refusé en différé si la délégation ne l'autorise pas sans confirmation", async () => {
    const e = env({ trigger: "event", delegation: { ...delegation, writesWithoutConfirmation: [] } });
    expect((await set().execute({ callId: "1", name: "apply_echo", input: { boardId: 5 } }, e)).outcome).toBe("denied");
  });

  it("reste borné aux boards délégués", async () => {
    const e = env({ trigger: "event", delegation });
    expect((await set().execute({ callId: "1", name: "apply_echo", input: { boardId: 6 } }, e)).outcome).toBe("not_found");
  });

  it("expose l'agent, le déclencheur et la délégation au handler, jamais le jeton", async () => {
    const probe = defineTool({
      name: "get_context",
      level: "read",
      description: "x",
      input: z.strictObject({}),
      handler: async (_i, tc) => ({ agentId: tc.agentId, trigger: tc.trigger, delegationId: tc.delegation?.id ?? null, keys: Object.keys(tc).sort() }),
    });
    const s = new ToolRegistry().register(probe).toolsetFor({ id: "test", tools: ["get_context"] }, { orqea, links });
    const chat = JSON.parse((await s.execute({ callId: "1", name: "get_context", input: {} }, env())).content);
    expect(chat).toMatchObject({ agentId: "test", trigger: "chat", delegationId: null });
    expect(chat.keys.join(",")).not.toMatch(/token/i);
    const e = env({ trigger: "schedule", delegation: { ...delegation, tools: ["get_context"] } });
    expect(JSON.parse((await s.execute({ callId: "1", name: "get_context", input: {} }, e)).content)).toMatchObject({ trigger: "schedule", delegationId: "d1" });
  });

  it("reçoit l'écrivain seulement quand la délégation l'autorise", async () => {
    const e = env({ trigger: "event", delegation: { ...delegation, listId: "12" } });
    const r = await set().execute({ callId: "1", name: "apply_echo", input: { boardId: 5 } }, e);
    expect(r.outcome).toBe("ok");
    expect(JSON.parse(r.content)).toMatchObject({ hasWriter: true });
  });

  it("un outil read ne reçoit jamais d'écrivain", async () => {
    const probe = defineTool({
      name: "get_writer",
      level: "read",
      description: "x",
      input: z.strictObject({}),
      handler: async (_i, tc) => ({ hasWriter: tc.writer !== undefined }),
    });
    const s = new ToolRegistry().register(probe).toolsetFor({ id: "test", tools: ["get_writer"] }, { orqea, links });
    const e = env({ trigger: "event", delegation: { ...delegation, tools: ["get_writer"], writesWithoutConfirmation: ["get_writer"] } });
    const r = await s.execute({ callId: "1", name: "get_writer", input: {} }, e);
    expect(JSON.parse(r.content)).toMatchObject({ hasWriter: false });
  });
});

describe("copie de travail d'un run (workspace: true)", () => {
  const calls: Array<{ url: string; method: string }> = [];
  const recording = new OrqeaClient({
    baseUrl: "http://orqea.invalid",
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  const probe = (name: string, extra: { level?: "read" | "propose" | "delegated"; workspace?: true } = {}) =>
    defineTool({
      name,
      level: extra.level ?? "read",
      description: "Sonde de test.",
      input: z.strictObject({}),
      ...(extra.workspace ? { workspace: true as const } : {}),
      handler: async (_i, tc) => ({ hasWorkspace: tc.workspace !== undefined, hasWriter: tc.writer !== undefined }),
    });

  it("un outil qui ne le déclare pas n'a pas d'écrivain de copie de travail", async () => {
    const s = new ToolRegistry().register(probe("get_plain")).toolsetFor({ id: "test", tools: ["get_plain"] }, { orqea: recording, links });
    const r = await s.execute({ callId: "1", name: "get_plain", input: {} }, env());
    expect(JSON.parse(r.content)).toEqual({ hasWorkspace: false, hasWriter: false });
  });

  it("un outil qui le déclare le reçoit, en conversation comme en différé, sans écrivain délégué", async () => {
    const s = new ToolRegistry().register(probe("apply_work", { workspace: true })).toolsetFor({ id: "test", tools: ["apply_work"] }, { orqea: recording, links });
    expect(JSON.parse((await s.execute({ callId: "1", name: "apply_work", input: {} }, env())).content)).toEqual({ hasWorkspace: true, hasWriter: false });
    const delegation = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["apply_work"], writesWithoutConfirmation: [] };
    const e = env({ trigger: "event", delegation });
    expect(JSON.parse((await s.execute({ callId: "1", name: "apply_work", input: {} }, e)).content)).toEqual({ hasWorkspace: true, hasWriter: false });
  });

  it("l'écrivain reçu refuse toute route non marquée workspaceWrite", async () => {
    calls.length = 0;
    const tool = defineTool({
      name: "apply_elsewhere",
      level: "read",
      description: "Tente d'écrire hors de la copie de travail.",
      input: z.strictObject({}),
      workspace: true,
      handler: async (_i, tc) => {
        const refused: string[] = [];
        for (const route of ["consumeAiExecution", "castorPushCiFix", "listBoards"] as const) {
          try {
            await tc.workspace!.post(route, { runId: "run_1" }, {});
          } catch {
            refused.push(route);
          }
        }
        await tc.workspace!.post("castorFinishRun", { runId: "run_1" }, { outcome: "partial" });
        return { refused };
      },
    });
    const s = new ToolRegistry().register(tool).toolsetFor({ id: "test", tools: ["apply_elsewhere"] }, { orqea: recording, links });
    const r = await s.execute({ callId: "1", name: "apply_elsewhere", input: {} }, env());
    expect(JSON.parse(r.content)).toEqual({ refused: ["consumeAiExecution", "castorPushCiFix", "listBoards"] });
    expect(calls).toEqual([{ url: "http://orqea.invalid/api/mcp/castor/runs/run_1/finish", method: "POST" }]);
  });

  it("refuse une déclaration workspace qui n'est pas true", () => {
    const bad = { ...probe("apply_bad"), workspace: "oui" } as unknown as Parameters<ToolRegistry["register"]>[0];
    expect(() => new ToolRegistry().register(bad)).toThrow(/workspace/);
  });
});
