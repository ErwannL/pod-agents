import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OrqeaClient, createLinkPolicy, nullLogger, type AgentToolset } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { startFakeOrqea, type FakeOrqea } from "../../../evals/support/fakeOrqea.ts";
import { IDS, TOKENS, isolationWorld } from "../../../evals/isolation/world.ts";
import { createDefaultRegistry } from "../src/index.ts";

let fake: FakeOrqea;
let tools: AgentToolset;

beforeAll(async () => {
  fake = await startFakeOrqea(isolationWorld());
  const registry = createDefaultRegistry();
  tools = registry.toolsetFor(
    { id: "test", tools: registry.names() },
    { orqea: new OrqeaClient({ baseUrl: fake.url }), links: createLinkPolicy({ publicOrigin: "https://orqea.test" }) },
  );
});
afterAll(() => fake.close());

async function call(name: string, input: Record<string, unknown> = {}, locale = "fr", deferred?: { boardIds: number[] }) {
  const ctx = createUserContext({
    token: TOKENS.alice,
    user: { id: 101, locale },
    agentId: "test",
    ...(deferred
      ? {
          trigger: "event" as const,
          delegation: { id: "dg-1", agentId: "test", boardIds: deferred.boardIds.map(String), tools: [name], writesWithoutConfirmation: [] },
        }
      : {}),
  });
  const r = await tools.execute({ callId: "c", name, input }, { ctx, signal: new AbortController().signal, logger: nullLogger, timeoutMs: 5_000 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON de test lu champ par champ
  return { ...r, data: JSON.parse(r.content) as Record<string, any> };
}

describe("outils de lecture", () => {
  it("list_my_tasks : mes cartes, triées par échéance, avec lien, chiffrées exclues et comptées", async () => {
    const r = await call("list_my_tasks");
    expect(r.outcome).toBe("ok");
    expect(r.data.tasks.map((t: { id: number }) => t.id)).toEqual([1102, IDS.taskAlice, 3102]);
    expect(r.data.tasks[0].url).toBe(`https://orqea.test/boards/${IDS.boardAlice}?card=1102`);
    expect(r.data.excludedEncryptedBoards).toBe(1);
    expect(r.data.note).toBe("1 board chiffré n'est pas consulté.");
  });

  it("list_my_tasks : filtres d'échéance dans le fuseau de l'utilisateur", async () => {
    expect((await call("list_my_tasks", { due: "overdue" })).data.tasks.map((t: { id: number }) => t.id)).toEqual([1102]);
    expect((await call("list_my_tasks", { due: "next_7_days" })).data.tasks.map((t: { id: number }) => t.id)).toEqual([IDS.taskAlice, 3102]);
    expect((await call("list_my_tasks", { due: "no_due_date" })).data.tasks).toEqual([]);
  });

  it("list_my_tasks : n'envoie jamais all=true (cartes des autres)", async () => {
    fake.requests.length = 0;
    await call("list_my_tasks", { status: "all" });
    expect(fake.requests.find((r) => r.path === "/api/mcp/tasks")?.query.all).toBeUndefined();
  });

  it("list_board_tasks : toutes les cartes d'un board visible, totaux avant filtre, board_id toujours envoyé", async () => {
    fake.requests.length = 0;
    const r = await call("list_board_tasks", { boardId: IDS.boardShared });
    expect(r.outcome).toBe("ok");
    expect(r.data.tasks.map((t: { id: number }) => t.id)).toEqual([IDS.taskShared, 3102]);
    expect(r.data.totals).toMatchObject({ total: 2, open: 2, completed: 0 });
    expect(r.data.countsByList).toEqual({ "À faire": { open: 1, completed: 0 }, "En cours": { open: 1, completed: 0 } });
    expect(fake.requests.find((q) => q.path === "/api/mcp/tasks")?.query).toEqual({ board_id: String(IDS.boardShared), all: "true" });
    const byList = await call("list_board_tasks", { boardId: IDS.boardShared, listId: 312 });
    expect(byList.data.tasks.map((t: { id: number }) => t.id)).toEqual([3102]);
    expect((await call("list_board_tasks", { boardId: IDS.boardBob })).outcome).toBe("not_found");
    const enc = await call("list_board_tasks", { boardId: IDS.boardEncrypted });
    expect(enc.outcome).toBe("denied");
    expect(enc.content).not.toContain("ENC-SECRET");
  });

  it("get_task : détail avec commentaires, et refus d'une carte chiffrée", async () => {
    const r = await call("get_task", { taskId: IDS.taskAlice });
    expect(r.data.task).toMatchObject({ id: IDS.taskAlice, title: "Rédiger le plan Alpha", description: "Plan du trimestre", boardTitle: "Alpha" });
    const enc = await call("get_task", { taskId: IDS.taskEncrypted });
    expect(enc.outcome).toBe("denied");
    expect(enc.content).toContain("chiffré");
    expect(enc.content).not.toContain("ENC-SECRET");
  });

  it("list_boards : boards chiffrés exclus et comptés", async () => {
    const r = await call("list_boards");
    expect(r.data.boards.map((b: { title: string }) => b.title)).toEqual(["Alpha", "Partagé"]);
    expect(r.data.excludedEncryptedBoards).toBe(1);
  });

  it("list_activity : faits typés, jamais activities.details", async () => {
    const r = await call("list_activity", { boardId: IDS.boardAlice });
    expect(r.data.total).toBe(2);
    expect(r.data.countsByType).toEqual({ "card.moved": 1, "comment.added": 1 });
    expect(r.content).not.toContain("DETAILS-SECRET");
    expect(r.data.events[0]).not.toHaveProperty("details");
    const bad = await call("list_activity", { boardId: IDS.boardAlice, since: "2026-01-10", until: "2026-01-01" });
    expect(bad.outcome).toBe("invalid_input");
  });

  it("list_notifications : celles d'un board chiffré sont masquées et comptées", async () => {
    const r = await call("list_notifications");
    expect(r.data.count).toBe(1);
    expect(r.data.hiddenFromEncryptedBoards).toBe(1);
    expect(r.data.notifications[0].url).toContain(`card=3102`);
  });

  it("get_timer : seul le temps de l'utilisateur ; minuteur sur carte chiffrée masqué", async () => {
    const r = await call("get_timer", { taskId: IDS.taskShared });
    expect(r.data.task).toEqual({ taskId: IDS.taskShared, totalMinutes: 30 });
    expect(r.data.running).toBeNull();
  });

  it("les messages suivent la langue de l'utilisateur", async () => {
    const r = await call("get_task", { taskId: IDS.taskBob }, "en");
    expect(r.data.message).toBe("Not found (or not accessible to you).");
  });
});

describe("get_task sous délégation (SEC-14, SEC-05)", () => {
  it("rend une carte d'un board délégué", async () => {
    const r = await call("get_task", { taskId: IDS.taskAlice }, "fr", { boardIds: [IDS.boardAlice] });
    expect(r.outcome).toBe("ok");
    expect(r.data.task).toMatchObject({ id: IDS.taskAlice, boardId: IDS.boardAlice });
  });

  it("une carte accessible mais hors des boards délégués est introuvable, sans rien en laisser sortir", async () => {
    const r = await call("get_task", { taskId: 3102 }, "fr", { boardIds: [IDS.boardAlice] });
    expect(r.outcome).toBe("not_found");
    expect(r.data).toEqual({ error: "not_found", message: "Introuvable (ou inaccessible pour vous)." });
    expect(r.content).not.toContain("Envoyer le compte rendu");
    const en = await call("get_task", { taskId: 3102 }, "en", { boardIds: [IDS.boardAlice] });
    expect(en.data.message).toBe("Not found (or not accessible to you).");
  });

  it("une carte d'un board chiffré hors délégation est introuvable ; déléguée, elle reste refusée (SEC-13)", async () => {
    const outside = await call("get_task", { taskId: IDS.taskEncrypted }, "fr", { boardIds: [IDS.boardAlice] });
    expect(outside.outcome).toBe("not_found");
    const inside = await call("get_task", { taskId: IDS.taskEncrypted }, "fr", { boardIds: [IDS.boardEncrypted] });
    expect(inside.outcome).toBe("denied");
    for (const r of [outside, inside]) expect(r.content).not.toContain("ENC-SECRET");
  });

  it("une délégation qui couvrirait à tort le board de B ne donne rien de B", async () => {
    const r = await call("get_task", { taskId: IDS.taskBob }, "fr", { boardIds: [IDS.boardBob] });
    expect(r.outcome).toBe("not_found");
    expect(r.content).not.toContain("B-SECRET");
  });
});
