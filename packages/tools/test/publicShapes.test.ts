// Formes des routes publiques documentées par `GET /api` : tant que les routes `/api/mcp` sont « à
// confirmer contre workRoutes.js », les outils doivent aussi lire la forme publique équivalente.

import { describe, expect, it } from "vitest";
import { OrqeaClient, createLinkPolicy, nullLogger } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { createDefaultRegistry } from "../src/index.ts";

function toolsAnswering(bodies: Record<string, unknown>) {
  const registry = createDefaultRegistry();
  const orqea = new OrqeaClient({
    baseUrl: "http://orqea.internal",
    fetch: (async (url: string) => {
      const path = new URL(String(url)).pathname;
      const body = bodies[path];
      return body === undefined
        ? new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 })
        : new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });
  const toolset = registry.toolsetFor({ id: "test", tools: registry.names() }, { orqea, links: createLinkPolicy({ publicOrigin: "https://orqea.test" }), now: () => new Date("2026-12-11T10:00:00Z") });
  return async (name: string, input: Record<string, unknown> = {}) => {
    const ctx = createUserContext({ token: "pod_test_token_0123456789", user: { id: 101 }, agentId: "test" });
    const r = await toolset.execute({ callId: "c", name, input }, { ctx, signal: new AbortController().signal, logger: nullLogger, timeoutMs: 5_000 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de test lu champ par champ
    return { ...r, data: JSON.parse(r.content) as Record<string, any> };
  };
}

describe("formes publiques (GET /api)", () => {
  it("list_boards lit { owned, memberOf } (GET /api/boards), rôle déduit, chiffré exclu et compté", async () => {
    const call = toolsAnswering({
      "/api/mcp/boards": {
        owned: [{ id: 1, title: "Alpha" }, { id: 2, title: "Coffre", encryption_enabled: 1 }],
        memberOf: [{ id: 3, title: "Partagé" }],
      },
    });
    const r = await call("list_boards");
    expect(r.outcome).toBe("ok");
    expect(r.data.boards.map((b: { id: number; role: string }) => [b.id, b.role])).toEqual([
      [1, "owner"],
      [3, "member"],
    ]);
    expect(r.data.excludedEncryptedBoards).toBe(1);
  });

  it("list_my_tasks lit la forme du calendrier { dated, undated } (GET /api/calendar/user)", async () => {
    const call = toolsAnswering({
      "/api/mcp/tasks": {
        dated: [{ id: 10, title: "Datée", board_id: 1, start_datetime: "2026-12-12 08:00:00", end_datetime: "2026-12-12 09:00:00" }],
        undated: [{ id: 11, title: "Sans date", board_id: 1 }],
      },
    });
    const r = await call("list_my_tasks");
    expect(r.data.tasks.map((t: { id: number }) => t.id)).toEqual([10, 11]);
    expect(r.data.tasks[0].dueAt).toBe("2026-12-12T09:00:00.000Z");
    expect(r.data.tasks[0].url).toBe("https://orqea.test/boards/1?card=10");
  });

  it("get_task lit members et une checklist résumée { total, done } (GET /api/cards/:id)", async () => {
    const call = toolsAnswering({
      "/api/mcp/tasks/10": {
        id: 10,
        title: "Carte",
        board_id: 1,
        members: [{ id: 101, username: "alice" }],
        labels: [{ id: 5, title: "Urgent", color: "#ff0000" }],
        checklist: { total: 4, done: 1 },
      },
    });
    const r = await call("get_task", { taskId: 10 });
    expect(r.data.task).toMatchObject({ id: 10, assignees: ["alice"], labels: ["Urgent"], checklist: [], checklistProgress: { total: 4, done: 1 } });
  });

  it("search_tasks compte les boards chiffrés exclus annoncés par la recherche globale", async () => {
    const call = toolsAnswering({ "/api/mcp/search": { cards: [{ id: 12, title: "Facturation", board_id: 1 }], excludedEncrypted: 2 } });
    const r = await call("search_tasks", { query: "factur" });
    expect(r.data.tasks.map((t: { id: number }) => t.id)).toEqual([12]);
    expect(r.data.note).toBe("2 boards chiffrés ne sont pas consultés.");
  });
});
