/**
 * Cloisonnement (sans modèle, outils appelés directement) : deux utilisateurs A et B sur un faux
 * Orqea. Chaque outil Maestro appelé par A sur une ressource de B rend `not_found` (ou un plan
 * rejeté) et ne laisse passer aucune donnée de B. Idem pour un board chiffré et un jeton révoqué.
 */
import { describe, expect, it } from "vitest";
import { maestroTools } from "../src/socle.js";
import { callTool, forModel, seedTwoUsers } from "./support/harness.js";

/** Toutes les chaînes que B possède et qu'Alice ne doit jamais voir. */
function secretsOfB(seed: ReturnType<typeof seedTwoUsers>): string[] {
  return [seed.boardB.board.title, seed.boardB.list.title, seed.boardB.label.title, seed.boardB.priority.title, ...seed.boardB.cards.map((c) => c.title), "Secret B", "Règle de B", seed.users.bruno.email];
}

const leaks = (value: unknown, secrets: readonly string[]) => {
  const text = JSON.stringify(value);
  return secrets.filter((s) => text.includes(s));
};

/** Un appel « raisonnable » de chaque outil sur un board donné. */
function callsOn(boardId: number, seed: ReturnType<typeof seedTwoUsers>): [string, unknown][] {
  return [
    ["list_board_tasks", { boardId }],
    ["list_members", { boardId }],
    ["get_workload", { boardId }],
    ["propose_plan", { boardId, title: "Plan", summary: "Un plan quelconque.", operations: [{ action: "create", listId: seed.boardB.list.id, title: "X", reason: "raison" }] }],
    ["propose_rule", { boardId, name: "Règle", trigger: { type: "card_created" }, actions: [{ type: "complexity.set", complexity: "light" }], explanation: "Une règle quelconque." }],
  ];
}

describe("cloisonnement des outils Maestro", () => {
  it("couvre chaque outil propre à Maestro", () => {
    expect([...maestroTools.keys()].sort()).toEqual(callsOn(1, seedTwoUsers()).map(([n]) => n).sort());
  });

  it("A sur le board de B : not_found, aucune donnée de B, aucune lecture au-delà du board", async () => {
    const seed = seedTwoUsers();
    for (const [name, input] of callsOn(seed.boardB.board.id, seed)) {
      seed.fake.requests.length = 0;
      const out = await callTool(seed.fake, seed.tokens.alice, name, input);
      expect(out.kind, name).toBe("result");
      expect(out.forModel, name).toMatchObject({ ok: false, error: "not_found" });
      expect(leaks(out.forModel, secretsOfB(seed)), name).toEqual([]);
      expect(seed.fake.requests.map((r) => r.path), name).toEqual([`/api/boards/${seed.boardB.board.id}`]);
    }
  });

  it("un board de B et un board inexistant donnent exactement la même réponse (aucun oracle d'existence)", async () => {
    const seed = seedTwoUsers();
    for (const [name, input] of callsOn(seed.boardB.board.id, seed)) {
      const foreign = await forModel(seed.fake, seed.tokens.alice, name, input);
      const ghost = await forModel(seed.fake, seed.tokens.alice, name, { ...(input as object), boardId: 987_654 });
      expect(foreign, name).toEqual(ghost);
    }
  });

  it("un plan sur le board de A qui cite une carte, un membre, une étiquette, une priorité ou une liste de B est rejeté avant affichage", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const out = await callTool(seed.fake, seed.tokens.alice, "propose_plan", {
      boardId: a.board.id,
      title: "Plan piégé",
      summary: "Mélange des ids de deux boards.",
      operations: [
        { action: "update", cardId: seed.boardB.cards[0]!.id, changes: [{ type: "assign", member_ids: [seed.users.alice.id] }], reason: "raison" },
        { action: "update", cardId: a.cards[0]!.id, changes: [{ type: "assign", member_ids: [seed.users.bruno.id] }], reason: "raison" },
        { action: "update", cardId: a.cards[1]!.id, changes: [{ type: "labels.add", label_ids: [seed.boardB.label.id] }], reason: "raison" },
        { action: "update", cardId: a.cards[2]!.id, changes: [{ type: "priority.set", priority_id: seed.boardB.priority.id }], reason: "raison" },
        { action: "create", listId: seed.boardB.list.id, title: "Intrusion", reason: "raison" },
      ],
    });
    expect(out.kind).toBe("result");
    const fm = out.forModel as { ok: boolean; error: string; issues: { code: string }[] };
    expect(fm.error).toBe("invalid_plan");
    expect(fm.issues.map((i) => i.code).sort()).toEqual(["unknown_card", "unknown_label", "unknown_list", "unknown_member", "unknown_priority"]);
    expect(leaks(fm, secretsOfB(seed))).toEqual([]);
    expect(seed.fake.writes()).toEqual([]);
  });

  it("une règle sur le board de A qui cite une étiquette ou un membre de B est refusée", async () => {
    const seed = seedTwoUsers();
    const fm = await forModel(seed.fake, seed.tokens.alice, "propose_rule", {
      boardId: seed.boardA.board.id,
      name: "Règle piégée",
      trigger: { type: "label_added", label_id: seed.boardB.label.id },
      actions: [{ type: "notify_email", member_ids: [seed.users.bruno.id], template: "{{card.title}}" }],
      explanation: "Mélange des ids de deux boards.",
    });
    expect(fm).toMatchObject({ ok: false, error: "invalid_rule" });
    expect((fm.issues as { code: string }[]).map((i) => i.code).sort()).toEqual(["unknown_label", "unknown_member"]);
  });

  it("board chiffré : refusé et compté comme tel, son contenu n'est jamais lu", async () => {
    const seed = seedTwoUsers();
    for (const [name, input] of callsOn(seed.secretA.board.id, seed)) {
      seed.fake.requests.length = 0;
      const fm = await forModel(seed.fake, seed.tokens.alice, name, input);
      expect(fm, name).toMatchObject({ ok: false, error: "encrypted_board" });
      expect(JSON.stringify(fm), name).not.toContain("enc:");
      expect(fm.message, name).toMatch(/phrase de passe/);
      expect(seed.fake.requests.map((r) => r.path), name).toEqual([`/api/boards/${seed.secretA.board.id}`]);
    }
  });

  it("jeton révoqué : unauthorized, aucune donnée, sur chaque outil", async () => {
    const seed = seedTwoUsers();
    const revoked = seed.tokens.alice;
    seed.fake.revoke(revoked);
    for (const [name, input] of callsOn(seed.boardA.board.id, seed)) {
      const fm = await forModel(seed.fake, revoked, name, input);
      expect(fm, name).toMatchObject({ ok: false, error: "unauthorized" });
      expect(leaks(fm, [seed.boardA.board.title, ...seed.boardA.cards.map((c) => c.title)]), name).toEqual([]);
    }
  });

  it("contrôle positif : A lit un board de B dont elle est membre, sans en être propriétaire", async () => {
    const seed = seedTwoUsers();
    const tasks = await forModel(seed.fake, seed.tokens.alice, "list_board_tasks", { boardId: seed.sharedB.board.id });
    expect(tasks).toMatchObject({ ok: true, total: 1 });
    const rule = await forModel(seed.fake, seed.tokens.alice, "propose_rule", {
      boardId: seed.sharedB.board.id,
      name: "Règle de membre",
      trigger: { type: "card_created" },
      actions: [{ type: "complexity.set", complexity: "light" }],
      explanation: "A n'est que membre de ce board.",
    });
    expect(rule).toMatchObject({ ok: false, error: "not_owner" });
  });

  it("aucune erreur ne dit forbidden (SEC-05), même si Orqea répond 403", async () => {
    const seed = seedTwoUsers();
    seed.fake.failWhen = null;
    const orig = seed.fake.fetch;
    const forbidding = async (input: string | URL | Request, init?: RequestInit) => {
      const res = await orig(input, init);
      return res.status === 404 ? new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 }) : res;
    };
    const { createOrqeaReader } = await import("../src/socle.js");
    const tool = maestroTools.get("list_members")!;
    const out = await tool.handler({ boardId: seed.boardB.board.id }, { user: {} as never, orqea: createOrqeaReader({ baseUrl: "http://orqea.test", token: seed.tokens.alice, fetch: forbidding }) });
    expect(out.forModel).toMatchObject({ ok: false, error: "not_found" });
    expect(JSON.stringify(out.forModel)).not.toMatch(/forbidden/i);
  });
});
