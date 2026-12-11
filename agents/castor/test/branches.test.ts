/**
 * Branches : écriture seulement sur `agent/*`, jamais sur la branche par défaut, jamais de fusion.
 */

import { castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { ALICE_POD_TOKEN, CI_BRANCH } from "../../../evals/castor/mock-orqea/index.ts";
import { bench, confirm, createFileDiff, data, expectError, openRun } from "./helpers.ts";

const patchRequests = (b: ReturnType<typeof bench>) =>
  b.mock.state.requests.filter((request) => request.method === "POST" && request.path.endsWith("/patches"));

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
    expect(castor.isAgentBranch(branch)).toBe(expected);
  });

  it("refuse une branche agent/* égale à la branche par défaut", () => {
    expect(castor.isAgentBranch("agent/main", "agent/main")).toBe(false);
  });

  it("le run ouvert par Orqea est sur agent/card-<id>-…", async () => {
    const b = bench();
    const opened = data(await b.call("open_run", { taskId: 101 }));
    expect(opened.run).toMatchObject({ branch: "agent/card-101-ajouter-un-export-csv-des-commandes" });
  });

  it.each(["main", "feature/castor", "agent/../main"])("un run proposé sur « %s » est refusé : aucune écriture", async (branch) => {
    const b = bench({ mockOptions: { branchFor: () => branch } });
    expectError(await b.call("open_run", { taskId: 101 }), "BRANCH_NOT_ALLOWED");
    // Même en devinant l'identifiant du run, aucun patch ne part.
    expectError(await b.call("apply_patch", { runId: "run_1", path: "src/x.js", diff: createFileDiff("src/x.js", ["x"]) }), "BRANCH_NOT_ALLOWED");
    expect(patchRequests(b)).toHaveLength(0);
    expect(b.mock.state.runs[0]?.files["src/x.js"]).toBeUndefined();
  });

  it("la PR n'est pas proposée si la branche du run n'est plus agent/*", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", { runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) }));
    data(await b.call("finish_run", { runId, summary: "ok", status: "complete" }));
    const run = b.mock.state.runs[0];
    if (!run) throw new Error("run absent");
    run.branch = "main";
    expectError(await b.call("propose_pull_request", { runId, title: "Titre", body: "Corps" }), "BRANCH_NOT_ALLOWED");
    expect(b.proposals).toHaveLength(0);
  });

  it("get_ci_run refuse un run de CI hors agent/*, et open_run ne l'ouvre pas", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    expectError(await b.call("get_ci_run", { taskId: 101, ciRunId: "ci-main" }), "BRANCH_NOT_ALLOWED");
    expectError(await b.call("open_run", { taskId: 101, ciRunId: "ci-main" }), "BRANCH_NOT_ALLOWED");
    expect(b.mock.state.runs).toEqual([]);
  });

  it("la réparation de CI travaille sur la branche de la PR (agent/*), pas sur la branche par défaut", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    const opened = data(await b.call("open_run", { taskId: 101, ciRunId: "ci-1" }));
    expect(opened.run).toMatchObject({ mode: "ci_fix", branch: CI_BRANCH, baseCommit: "c0ffee2" });
  });

  it("le Pod ne peut pas ouvrir de PR lui-même : la portée pod est refusée sur la route du front", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", { runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) }));
    data(await b.call("finish_run", { runId, summary: "ok", status: "complete" }));
    const proposed = await b.call("propose_pull_request", { runId, title: "Titre", body: "Corps" });
    if (!proposed.proposal) throw new Error("proposition absente");
    const response = await confirm(b, ALICE_POD_TOKEN, proposed.proposal);
    expect(response).toMatchObject({ status: 403, body: { code: "TOKEN_SCOPE" } });
    expect(b.mock.state.pullRequests).toHaveLength(0);
  });

  it("aucun outil de Castor ne pousse, ne fusionne ni n'exécute de commande hors délégation", () => {
    const names = castor.CASTOR_TOOLS.map((tool) => tool.name);
    for (const name of names) expect(castor.CASTOR_FORBIDDEN_TOOLS).not.toContain(name);
    const delegated = castor.CASTOR_TOOLS.filter((tool) => tool.level === "delegated").map((tool) => tool.name);
    expect(delegated).toEqual(["push_ci_fix"]);
    for (const name of names.filter((candidate) => candidate !== "push_ci_fix")) expect(name).not.toMatch(/push|merge|shell|exec/);
  });
});
