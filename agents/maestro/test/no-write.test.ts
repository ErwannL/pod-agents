/**
 * Pas d'écriture du Pod : un faux Orqea enregistre toutes les requêtes ; aucun outil Maestro,
 * propositions comprises, n'envoie autre chose qu'un GET sur une route outil du catalogue.
 */
import { ORQEA_ROUTES, type ToolExecutionResult } from "@pod/core";
import { maestro } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { callTool, inDays, seedTwoUsers } from "./support/harness.ts";

/** Clés de route lues par les outils propres à Maestro (`packages/core/src/orqea/routes.ts`). */
const MAESTRO_READ_ROUTES = ["getBoard", "listBoardMembers", "listListCards", "listBoardCards", "getBoardWorkload", "listBoardRules", "getRulesCatalog"] as const;

function validCalls(seed: ReturnType<typeof seedTwoUsers>): [string, unknown][] {
  const a = seed.boardA;
  return [
    ["list_board_cards", { boardId: a.board.id }],
    ["list_board_cards", { boardId: a.board.id, overdue: true, status: "open" }],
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
      const results: ToolExecutionResult[] = [];
      for (const [name, input] of validCalls(seed)) results.push(await callTool(seed.fake, seed.tokens.alice, name, input));
      // Les propositions ont bien été construites…
      expect(results.filter((r) => r.proposal !== undefined)).toHaveLength(2);
      for (const r of results) expect(r.outcome, r.content).toBe("ok");
      // … et rien n'est parti d'autre que des lectures des routes outils du socle.
      expect(seed.fake.requests.length).toBeGreaterThan(10);
      expect(seed.fake.requests.filter((r) => r.method !== "GET")).toEqual([]);
      expect(seed.fake.requests.filter((r) => !r.path.startsWith("/api/mcp/"))).toEqual([]);
    });
  }

  it("aucun outil Maestro n'est délégué : le registre ne lui donne jamais d'écrivain", () => {
    for (const t of maestro.MAESTRO_TOOLS) expect(t.level, t.name).not.toBe("delegated");
  });

  it("les routes lues par Maestro sont des GET réservés aux outils, au catalogue du socle", () => {
    for (const key of MAESTRO_READ_ROUTES) {
      const route = ORQEA_ROUTES[key];
      expect(route, key).toMatchObject({ method: "GET", tool: true });
      expect(route.path.startsWith("/api/mcp/"), key).toBe(true);
    }
  });
});
