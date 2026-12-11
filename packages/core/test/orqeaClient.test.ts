import { describe, expect, it } from "vitest";
import { OrqeaClient, OrqeaError, createMemoryLogger } from "../src/index.ts";
import { ctx } from "./helpers.ts";

type Call = { url: string; init: RequestInit };

function client(respond: (call: Call) => Response | Promise<Response>, extra: { timeoutMs?: number; maxBodyBytes?: number } = {}) {
  const calls: Call[] = [];
  const logger = createMemoryLogger();
  const orqea = new OrqeaClient({
    baseUrl: "http://orqea.internal:3000/",
    logger,
    fetch: (async (url: string, init: RequestInit) => {
      const call = { url: String(url), init };
      calls.push(call);
      return respond(call);
    }) as typeof fetch,
    ...extra,
  });
  return { orqea, calls, logger };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("client Orqea", () => {
  it("porte le jeton du contexte en Bearer, et la corrélation", async () => {
    const { orqea, calls } = client(() => json(200, { boards: [] }));
    const c = ctx();
    await orqea.reader(c).get("listBoards");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer pod_test_token_0123456789");
    expect(headers["x-correlation-id"]).toBe(c.correlationId);
    expect(calls[0]!.url).toBe("http://orqea.internal:3000/api/mcp/boards");
    expect(calls[0]!.init.redirect).toBe("error");
  });

  it("n'admet que les paramètres déclarés de la route, et des segments sains", async () => {
    const { orqea, calls } = client(() => json(200, {}));
    await orqea.reader(ctx()).get("listMyTasks", { board_id: 4 });
    expect(calls[0]!.url).toBe("http://orqea.internal:3000/api/mcp/tasks?board_id=4");
    await expect(orqea.reader(ctx()).get("listMyTasks", { user_id: 2 })).rejects.toThrow(/non admis/);
    // Les cartes des autres ne passent jamais par « mes tâches » : `all` n'est admis que sur listBoardTasks.
    await expect(orqea.reader(ctx()).get("listMyTasks", { all: true })).rejects.toThrow(/non admis/);
    await expect(orqea.reader(ctx()).get("getTask", { taskId: "../admin" })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(orqea.reader(ctx()).get("getTask", { taskId: "1?x=2" })).rejects.toBeInstanceOf(OrqeaError);
    expect(calls).toHaveLength(1);
  });

  it("refuse aux outils une route hors catalogue des lectures", () => {
    const { orqea } = client(() => json(200, {}));
    expect(() => orqea.reader(ctx()).get("consumeAiExecution" as never)).toThrow(/non lisible/);
  });

  it.each([
    [401, { code: "TOKEN_REVOKED" }, "token_revoked"],
    [401, { code: "UNAUTHORIZED" }, "unauthorized"],
    [410, { code: "ACCOUNT_ERASED" }, "unauthorized"],
    [403, { code: "TOKEN_SCOPE" }, "token_scope"],
    [403, { code: "FORBIDDEN" }, "not_found"],
    [404, { code: "NOT_FOUND" }, "not_found"],
    [402, { code: "AI_QUOTA_EXCEEDED", upgradeUrl: "https://orqea.test/pricing" }, "quota_exceeded"],
    [429, { code: "AI_QUOTA_EXCEEDED" }, "quota_exceeded"],
    [429, { code: "RATE_LIMITED" }, "rate_limited"],
    [400, { code: "BAD_REQUEST" }, "invalid_request"],
    [500, {}, "unavailable"],
    [503, {}, "unavailable"],
  ])("HTTP %i %j → %s", async (status, body, code) => {
    const { orqea } = client(() => json(status, body));
    const err = await orqea.reader(ctx()).get("listBoards").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrqeaError);
    expect((err as OrqeaError).code).toBe(code);
    if (status === 403 && code === "not_found") expect((err as OrqeaError).status).toBe(404);
    if (status === 402) expect((err as OrqeaError).upgradeUrl).toBe("https://orqea.test/pricing");
  });

  it("transforme une panne réseau ou un délai dépassé en « indisponible »", async () => {
    const { orqea } = client(() => {
      throw new TypeError("fetch failed");
    });
    await expect(orqea.reader(ctx()).get("listBoards")).rejects.toMatchObject({ code: "unavailable" });
    const slow = client(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError")));
        }),
      { timeoutMs: 30 },
    );
    await expect(slow.orqea.reader(ctx()).get("listBoards")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("plafonne la taille d'une réponse", async () => {
    const { orqea } = client(() => json(200, { big: "x".repeat(5_000) }), { maxBodyBytes: 1_000 });
    await expect(orqea.reader(ctx()).get("listBoards")).rejects.toMatchObject({ code: "bad_response" });
  });

  it("ne journalise ni le jeton ni les paramètres", async () => {
    const { orqea, logger } = client(() => json(404, { code: "NOT_FOUND" }));
    await orqea.reader(ctx()).get("searchTasks", { q: "salaire confidentiel" }).catch(() => undefined);
    const all = logger.lines.join("\n");
    expect(all).toContain("orqea.call");
    expect(all).not.toContain("pod_test_token");
    expect(all).not.toContain("confidentiel");
  });

  it("identify n'appelle que /api/user/me (route confirmée par GET /api)", async () => {
    const { orqea, calls } = client(() => json(200, { id: 1 }));
    await orqea.identify("pod_test_token_0123456789", "corr-0123456789");
    expect(new URL(calls[0]!.url).pathname).toBe("/api/user/me");
  });
});

describe("écrivain délégué (SEC-08, SEC-14)", () => {
  const delegation = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["apply_x"], writesWithoutConfirmation: ["apply_x"] };

  it("n'existe pas en chat ni sans délégation", () => {
    const { orqea } = client(() => json(200, {}));
    expect(() => orqea.writer(ctx())).toThrow(/délégation/);
  });

  it("refuse toute route qui n'est pas marquée delegatedWrite", () => {
    const { orqea, calls } = client(() => json(200, {}));
    const w = orqea.writer(ctx({ trigger: "event", delegation }));
    expect(() => w.post("listBoards", {}, {})).toThrow(/non inscriptible/);
    expect(() => w.post("consumeAiExecution", {}, {})).toThrow(/non inscriptible/);
    expect(calls).toHaveLength(0);
  });
});

describe("appels de service de la passerelle (exécuteur différé)", () => {
  const SECRET = "orqea-pod-service-secret-0123456789abcdef";

  it("n'appellent que les routes de service, avec le secret du Pod en Bearer", async () => {
    const { orqea, calls } = client(() => json(200, { token: "tok", delegation: {} }));
    await orqea.serviceRequest(SECRET, "corr-0123456789", "redeemDelegation", { delegationId: "dg-1" }, { body: { agentId: "echo" } });
    expect(new URL(calls[0]!.url).pathname).toBe("/api/pod/delegations/dg-1/token");
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET}`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ agentId: "echo" });
    await expect(orqea.serviceRequest(SECRET, "corr-0123456789", "listBoards")).rejects.toThrow(/pas une route de service/);
    await expect(orqea.serviceRequest("court", "corr-0123456789", "stopDelegation", { delegationId: "dg-1" })).rejects.toThrow(/invalide/);
    expect(calls).toHaveLength(1);
  });

  it("une route de service n'est jamais appelée avec un jeton d'utilisateur ni par un outil", async () => {
    const { orqea, calls } = client(() => json(200, {}));
    await expect(orqea.request(ctx(), "redeemDelegation", { delegationId: "dg-1" })).rejects.toThrow(/jamais avec un jeton/);
    const delegation = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["apply_x"], writesWithoutConfirmation: ["apply_x"] };
    expect(() => orqea.writer(ctx({ trigger: "event", delegation })).post("stopDelegation", { delegationId: "d1" }, {})).toThrow(/non inscriptible/);
    expect(calls).toHaveLength(0);
  });

  it("ne journalisent pas le secret", async () => {
    const { orqea, logger } = client(() => new Response(null, { status: 204 }));
    await orqea.serviceRequest(SECRET, "corr-0123456789", "stopDelegation", { delegationId: "dg-1" }, { body: { agentId: "echo", reason: "board_access_lost" } });
    expect(logger.lines.join("\n")).not.toContain(SECRET);
  });
});

describe("écrivain de la copie de travail d'un run (workspaceWrite)", () => {
  it("écrit en POST sur une route marquée workspaceWrite, avec le jeton du contexte, en conversation", async () => {
    const { orqea, calls } = client(() => json(200, { patch: { path: "src/a.js" } }));
    const w = orqea.workspaceWriter(ctx());
    await w.post("castorApplyPatch", { runId: "run_1" }, { path: "src/a.js", diff: "@@" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.url).toBe("http://orqea.internal:3000/api/mcp/castor/runs/run_1/patches");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer pod_test_token_0123456789");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ path: "src/a.js", diff: "@@" });
  });

  it("refuse toute route non marquée : lecture, quota, écriture déléguée", () => {
    const { orqea, calls } = client(() => json(200, {}));
    const w = orqea.workspaceWriter(ctx());
    expect(() => w.post("listBoards", {}, {})).toThrow(/copie de travail/);
    expect(() => w.post("castorGetRun", { runId: "run_1" }, {})).toThrow(/copie de travail/);
    expect(() => w.post("consumeAiExecution", {}, {})).toThrow(/copie de travail/);
    expect(() => w.post("castorPushCiFix", { runId: "run_1" }, {})).toThrow(/copie de travail/);
    expect(() => w.post("inconnue" as never, {}, {})).toThrow(/copie de travail/);
    expect(calls).toHaveLength(0);
  });

  it("l'écrivain délégué refuse les routes de la copie de travail", () => {
    const { orqea } = client(() => json(200, {}));
    const delegation = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["apply_x"], writesWithoutConfirmation: ["apply_x"] };
    const w = orqea.writer(ctx({ trigger: "event", delegation }));
    expect(() => w.post("castorApplyPatch", { runId: "run_1" }, {})).toThrow(/non inscriptible/);
  });

  it("garde la validation des segments de chemin", async () => {
    const { orqea, calls } = client(() => json(200, {}));
    await expect(orqea.workspaceWriter(ctx()).post("castorApplyPatch", { runId: "../x" }, {})).rejects.toMatchObject({ code: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
});
