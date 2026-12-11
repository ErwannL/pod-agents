/**
 * Pas d'écriture du Pod : un faux Orqea enregistre toutes les requêtes ; aucun outil Maestro,
 * propositions comprises, n'envoie autre chose qu'un GET.
 */
import { describe, expect, it } from "vitest";
import { createOrqeaReader, readOnly, type SocleToolResult } from "../src/socle.ts";
import { callTool, inDays, seedTwoUsers } from "./support/harness.ts";

function validCalls(seed: ReturnType<typeof seedTwoUsers>): [string, unknown][] {
  const a = seed.boardA;
  return [
    ["list_board_tasks", { boardId: a.board.id }],
    ["list_board_tasks", { boardId: a.board.id, overdue: true, status: "open" }],
    ["list_members", { boardId: a.board.id }],
    ["get_workload", { boardId: a.board.id, horizonDays: 14 }],
    [
      "propose_plan",
      {
        boardId: a.board.id,
        title: "Plan complet",
        summary: "Création, modification et archivage.",
        operations: [
          { action: "create", listId: a.lists.todo.id, title: "Nouvelle carte", changes: [{ type: "dates.set", end_datetime: inDays(7) }], reason: "raison" },
          { action: "update", cardId: a.cards[1]!.id, changes: [{ type: "assign", member_ids: [seed.users.lea.id] }], reason: "raison" },
          { action: "archive", cardId: a.cards[4]!.id, reason: "raison" },
        ],
      },
    ],
    [
      "propose_rule",
      {
        boardId: a.board.id,
        name: "Livré en Fait",
        trigger: { type: "card_moved", list_id: a.lists.done.id },
        actions: [{ type: "labels.add", label_ids: [a.labels.shipped.id] }],
        explanation: "Chaque carte en Fait est étiquetée Livré.",
      },
    ],
  ];
}

describe("le Pod n'écrit jamais dans Orqea", () => {
  for (const routes of [
    { label: "routes du contrat présentes", options: {} },
    { label: "routes du contrat absentes (replis)", options: { tasksRoute: false, workloadRoute: false, prioritiesRoute: false } },
  ]) {
    it(`aucune requête autre que GET (${routes.label})`, async () => {
      const seed = seedTwoUsers(routes.options);
      const results: SocleToolResult[] = [];
      for (const [name, input] of validCalls(seed)) results.push(await callTool(seed.fake, seed.tokens.alice, name, input));
      // Les propositions ont bien été construites…
      expect(results.filter((r) => r.kind === "proposal")).toHaveLength(2);
      for (const r of results) expect((r.forModel as { ok: boolean }).ok).toBe(true);
      // … et rien n'est parti d'autre que des lectures.
      expect(seed.fake.requests.length).toBeGreaterThan(10);
      expect(seed.fake.requests.filter((r) => r.method !== "GET")).toEqual([]);
    });
  }

  it("le client vu par un outil n'a que get, même si celui du socle sait écrire", () => {
    const socleClient = {
      get: async () => ({}),
      post: async () => ({}),
      put: async () => ({}),
      delete: async () => ({}),
      request: async () => ({}),
    };
    const reader = readOnly(socleClient);
    expect(Object.keys(reader)).toEqual(["get"]);
    expect(Object.isFrozen(reader)).toBe(true);
  });

  it("le client autonome n'émet que des GET et ne fait pas fuiter le jeton hors de l'en-tête", async () => {
    const seen: { method: string; url: string; auth: string | null }[] = [];
    const reader = createOrqeaReader({
      baseUrl: "http://orqea.test/",
      token: "jeton-secret",
      fetch: async (input, init) => {
        seen.push({ method: init?.method ?? "GET", url: input instanceof Request ? input.url : input.toString(), auth: new Headers(init?.headers).get("authorization") });
        return new Response("{}", { status: 200 });
      },
    });
    await reader.get("/api/boards/1", { a: 1, b: undefined });
    expect(seen).toEqual([{ method: "GET", url: "http://orqea.test/api/boards/1?a=1", auth: "Bearer jeton-secret" }]);
    expect(Object.keys(reader)).toEqual(["get"]);
    expect(JSON.stringify(reader)).not.toContain("jeton-secret");
    await expect(reader.get("https://ailleurs.example/api/x")).rejects.toThrow(/inattendu/);
  });
});
