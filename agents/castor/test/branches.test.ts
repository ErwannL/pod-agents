/**
 * Branches : écriture seulement sur `agent/*`, jamais sur la branche par défaut, jamais de fusion.
 */

import { describe, expect, it } from "vitest";
import { isAgentBranch } from "../tools.js";
import { ALICE_POD_TOKEN, MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.js";
import { bench, createFileDiff, data, expectError } from "./helpers.js";

describe("branches agent/*", () => {
  it.each([
    ["agent/card-101-export-csv", true],
    ["agent/card-1", true],
    ["agent/ci/fix-lint", true],
    ["main", false],
    ["master", false],
    ["feature/x", false],
    ["agent", false],
    ["agent/", false],
    ["agent/../main", false],
    ["agent//x", false],
    ["Agent/card-1", false],
    ["refs/heads/agent/x", false],
    ["agent/x.lock", false],
    ["agent/x y", false],
  ])("isAgentBranch(%s) = %s", (branch, expected) => {
    expect(isAgentBranch(branch)).toBe(expected);
  });

  it("refuse une branche agent/* égale à la branche par défaut", () => {
    expect(isAgentBranch("agent/main", "agent/main")).toBe(false);
  });

  it("le run ouvert par Orqea est sur agent/card-<id>-…", async () => {
    const b = bench();
    data(await b.call("list_tree", { taskId: "101" }));
    expect(b.exec.deps.session.run?.branch).toBe("agent/card-101-ajouter-un-export-csv-des-commandes");
  });

  it.each(["main", "feature/castor", "agent/../main"])(
    "un run proposé sur « %s » est refusé : aucun outil ne lit ni n'écrit",
    async (branch) => {
      const b = bench({ mockOptions: { branchFor: () => branch } });
      expectError(await b.call("list_tree", { taskId: "101" }), "BRANCH_NOT_ALLOWED");
      expectError(
        await b.call("apply_patch", { taskId: "101", path: "src/x.js", diff: createFileDiff("src/x.js", ["x"]) }),
        "BRANCH_NOT_ALLOWED",
      );
      expect(b.exec.deps.session.run).toBeNull();
      expect(b.mock.state.requests.filter((request) => request.path.endsWith("/patches"))).toHaveLength(0);
      expect(b.logger.events).toContainEqual({ event: "castor.guard", guard: "branch", tool: "list_tree" });
    },
  );

  it("la PR n'est pas proposée si la branche du run n'est plus agent/*", async () => {
    const b = bench();
    data(await b.call("apply_patch", { taskId: "101", path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) }));
    data(await b.call("finish", { taskId: "101", summary: "ok", status: "complete" }));
    const run = b.exec.deps.session.run;
    if (!run) throw new Error("run absent");
    run.branch = "main";
    expectError(await b.call("propose_pull_request", { taskId: "101", title: "Titre", body: "Corps" }), "BRANCH_NOT_ALLOWED");
    expect(b.exec.deps.session.proposals).toHaveLength(0);
  });

  it("get_ci_run refuse un run de CI hors agent/*", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    expectError(await b.call("get_ci_run", { taskId: "101", ciRunId: "ci-main" }), "BRANCH_NOT_ALLOWED");
    expect(b.mock.state.runs).toEqual([]);
  });

  it("le Pod ne peut pas ouvrir de PR lui-même : la portée pod est refusée sur la route du front", async () => {
    const mock = new MockOrqea(standardData());
    const b = bench({ mock });
    data(await b.call("apply_patch", { taskId: "101", path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) }));
    data(await b.call("finish", { taskId: "101", summary: "ok", status: "complete" }));
    const proposal = (await b.call("propose_pull_request", { taskId: "101", title: "Titre", body: "Corps" }));
    if (!proposal.ok || !proposal.proposal) throw new Error("proposition absente");
    const response = await mock.transportFor(ALICE_POD_TOKEN).request({
      method: "POST",
      path: proposal.proposal.call.path,
      body: proposal.proposal.call.body,
    });
    expect(response.status).toBe(403);
    expect(mock.state.pullRequests).toHaveLength(0);
  });
});
