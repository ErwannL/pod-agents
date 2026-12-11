/**
 * SEC-14 pour les outils qui reçoivent un `runId` : sous délégation, un run dont la carte n'est pas sur
 * un board délégué n'existe pas (SEC-05), même si l'utilisateur a accès à ce run. Le jeton est ici le
 * jeton `pod` d'Alice : le faux Orqea ne filtre rien, c'est donc bien le Pod qui refuse.
 */

import type { Delegation } from "@pod/core";
import { castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.ts";
import { T0, bench, createFileDiff, data, openRun } from "./helpers.ts";

const ALL = { CASTOR_PLAN_FIRST: "off", CASTOR_CI_REPAIR: "on" };

function delegationOn(boardIds: string[]): Delegation {
  return {
    id: "d-alice-run",
    agentId: "castor",
    boardIds,
    tools: [...new Set([...castor.castorToolNames({ planFirst: true, ciRepair: true }), "get_task"])],
    writesWithoutConfirmation: ["push_ci_fix"],
    repo: "acme/shop",
    branchPattern: "agent/*",
  };
}

/** Un appel nominal par outil qui prend un runId. */
const RUN_TOOLS: ReadonlyArray<[string, (runId: string) => Record<string, unknown>]> = [
  ["list_tree", (runId) => ({ runId })],
  ["read_file", (runId) => ({ runId, path: "src/orders.js" })],
  ["search_repo", (runId) => ({ runId, query: "export" })],
  ["apply_patch", (runId) => ({ runId, path: "src/nouveau.js", diff: createFileDiff("src/nouveau.js", ["export const x = 1;"]) })],
  ["finish_run", (runId) => ({ runId, summary: "Fini.", status: "complete" })],
  ["propose_pull_request", (runId) => ({ runId, title: "Ajoute un export", body: "Corps de la PR." })],
  ["propose_code_plan", (runId) => ({ runId, plan: "1. Faire ceci." })],
  ["propose_ci_fix", (runId) => ({ runId, commitMessage: "fix: lint" })],
  ["push_ci_fix", (runId) => ({ runId, commitMessage: "fix: lint" })],
];

/** Run ouvert par Alice en conversation sur la carte 101 (board b-shop). */
async function aliceRun(): Promise<{ mock: MockOrqea; runId: string }> {
  const mock = new MockOrqea(standardData(), { now: () => T0 });
  const runId = await openRun(bench({ mock, env: ALL }), 101);
  return { mock, runId };
}

function stateWithoutRequests(mock: MockOrqea): string {
  return JSON.stringify({ ...mock.state, requests: [] });
}

describe("outils à runId sous délégation (SEC-14)", () => {
  it.each(RUN_TOOLS)("%s : run d'une carte hors des boards délégués → not_found, sans écrire", async (tool, input) => {
    const { mock, runId } = await aliceRun();
    const before = stateWithoutRequests(mock);
    const sent = mock.state.requests.length;
    const b = bench({ mock, env: ALL, trigger: "event", delegation: delegationOn(["b-api"]) });
    const result = await b.call(tool, input(runId));
    expect(result.ok).toBe(false);
    expect(["not_found", "denied"]).toContain(result.outcome);
    expect(result.content).not.toContain("src/orders.js");
    expect(result.content).not.toContain("listOrders");
    expect(stateWithoutRequests(mock)).toBe(before);
    // Au plus la relecture du run puis de sa carte : rien du dépôt, rien d'écrit.
    for (const request of mock.state.requests.slice(sent)) {
      expect(request.method).toBe("GET");
      expect(request.path).toMatch(new RegExp(`^/api/mcp/(castor/runs/${runId}|tasks/101)$`));
    }
  });

  it("le même run reste lisible sous une délégation qui couvre son board", async () => {
    const { mock, runId } = await aliceRun();
    const b = bench({ mock, env: ALL, trigger: "event", delegation: delegationOn(["b-shop"]) });
    const tree = data(await b.call("list_tree", { runId }));
    expect(JSON.stringify(tree)).toContain("src");
    const file = data(await b.call("read_file", { runId, path: "src/orders.js" }));
    expect(String(file.content)).toContain("listOrders");
  });

  it("en conversation, aucune relecture de plus : le contrôle ne s'applique que sous délégation", async () => {
    const { mock, runId } = await aliceRun();
    const b = bench({ mock, env: ALL });
    const file = data(await b.call("read_file", { runId, path: "src/orders.js" }));
    expect(String(file.content)).toContain("listOrders");
  });
});
