import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_PROPOSAL_TTL_MS, buildProposal, defineOperation, isExpired, parseProposal } from "../src/index.ts";

const move = defineOperation({
  key: "card.move",
  method: "PATCH",
  path: "/api/cards/:taskId/move",
  body: z.strictObject({ listId: z.number().int().positive() }),
  summary: (p: { taskId: number }, b: { listId: number }) => `Déplacer la carte ${p.taskId} vers la liste ${b.listId}`,
});

describe("propositions", () => {
  const now = new Date("2026-12-10T10:00:00Z");

  it("décrivent l'appel EXACT que le front exécutera après confirmation", () => {
    const p = buildProposal(move, { agentId: "maestro", tool: "propose_move", params: { taskId: 42 }, body: { listId: 7 }, now });
    expect(p.call).toEqual({ method: "PATCH", path: "/api/cards/42/move", body: { listId: 7 } });
    expect(p.summary).toBe("Déplacer la carte 42 vers la liste 7");
    expect(p.expiresAt).toBe(new Date(now.getTime() + DEFAULT_PROPOSAL_TTL_MS).toISOString());
    expect(parseProposal(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it("refusent un corps hors schéma et un paramètre de chemin suspect", () => {
    expect(() => buildProposal(move, { agentId: "maestro", tool: "propose_move", params: { taskId: 42 }, body: { listId: 7, userId: 1 } })).toThrow();
    expect(() => buildProposal(move, { agentId: "maestro", tool: "propose_move", params: { taskId: "../../admin" as never }, body: { listId: 7 } })).toThrow();
  });

  it("n'admettent ni DELETE, ni chemin hors /api/, ni remontée de dossier", () => {
    const body = z.strictObject({});
    expect(() => defineOperation({ key: "card.delete", method: "DELETE" as never, path: "/api/cards/:id", body, summary: () => "x" })).toThrow(/interdite/);
    expect(() => defineOperation({ key: "card.x", method: "POST", path: "/admin/x", body, summary: () => "x" })).toThrow();
    const p = buildProposal(move, { agentId: "maestro", tool: "propose_move", params: { taskId: 1 }, body: { listId: 2 } });
    expect(() => parseProposal({ ...p, call: { ...p.call, path: "/api/cards/../../users" } })).toThrow();
    expect(() => parseProposal({ ...p, call: { ...p.call, method: "DELETE" } })).toThrow();
    expect(() => parseProposal({ ...p, extra: true })).toThrow();
  });

  it("expirent", () => {
    const p = buildProposal(move, { agentId: "maestro", tool: "propose_move", params: { taskId: 1 }, body: { listId: 2 }, now, ttlMs: 1_000 });
    expect(isExpired(p, new Date(now.getTime() + 500))).toBe(false);
    expect(isExpired(p, new Date(now.getTime() + 1_000))).toBe(true);
  });
});
