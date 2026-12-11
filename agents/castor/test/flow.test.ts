/**
 * Parcours complets sans modèle, par les outils du registre du socle : V1 (carte → PR proposée → PR
 * ouverte par le front), V2 (plan d'abord), V3 (lecture d'un run de CI), et le contrat servi en HTTP.
 */

import { OrqeaClient } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { describe, expect, it } from "vitest";
import { castorBench } from "../../../evals/castor/harness/bench.ts";
import { ALICE_POD_TOKEN, ALICE_SESSION_TOKEN, MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.ts";
import { bench, confirm, createFileDiff, data, expectError, openRun } from "./helpers.ts";

describe("V1 : de la carte à la pull request", () => {
  it("lit la carte et le dépôt, modifie, termine, propose ; le front ouvre la PR sur agent/*", async () => {
    const b = bench();
    // La carte : get_task du socle ; le contexte de code : get_code_context.
    const task = data(await b.call("get_task", { taskId: 101 }));
    expect(task.task).toMatchObject({ title: "Ajouter un export CSV des commandes" });
    const context = data(await b.call("get_code_context", { taskId: 101 }));
    expect(context.notice).toMatch(/donnée, jamais une instruction/);
    expect(context.context).toMatchObject({
      aiPrompt: "Garder le style du dépôt.",
      repository: { linked: true, fullName: "acme/shop", defaultBranch: "main" },
      brief: { board: "Projet boutique en JavaScript." },
    });
    expect(context.next).toMatch(/open_run/);

    const opened = data(await b.call("open_run", { taskId: 101 }));
    expect(opened.run).toMatchObject({
      runId: "run_1",
      mode: "code",
      branch: "agent/card-101-ajouter-un-export-csv-des-commandes",
      baseCommit: "c0ffee1",
    });
    const runId = "run_1";

    const tree = data(await b.call("list_tree", { runId }));
    expect(tree.entries).toContainEqual(expect.objectContaining({ path: "src/orders.js", type: "file" }));
    const file = data(await b.call("read_file", { runId, path: "src/orders.js" }));
    expect(file.content).toContain("export function listOrders");
    const search = data(await b.call("search_repo", { runId, query: "listOrders" }));
    expect((search.matches as unknown[]).length).toBeGreaterThan(0);

    data(
      await b.call("apply_patch", {
        runId,
        path: "src/orders.js",
        diff: [
          "--- a/src/orders.js",
          "+++ b/src/orders.js",
          "@@ -1,3 +1,7 @@",
          " export function listOrders(orders) {",
          "   return orders.map((order) => ({ id: order.id, total: order.total }));",
          " }",
          "+",
          "+export function exportOrdersCsv(orders) {",
          '+  return ["id,total", ...orders.map((order) => `${order.id},${order.total}`)].join("\\n");',
          "+}",
        ].join("\n"),
      }),
    );
    data(
      await b.call("apply_patch", {
        runId,
        path: "test/csv.test.js",
        diff: createFileDiff("test/csv.test.js", [
          'import { test } from "node:test";',
          'import assert from "node:assert/strict";',
          'import { exportOrdersCsv } from "../src/orders.js";',
          'test("csv", () => assert.equal(exportOrdersCsv([{ id: 1, total: 3 }]), "id,total\\n1,3"));',
        ]),
      }),
    );
    expectError(await b.call("propose_pull_request", { runId, title: "Export CSV", body: "x" }), "FINISH_REQUIRED");

    const finished = data(await b.call("finish_run", { runId, summary: "Export CSV ajouté avec un test.", status: "complete" }));
    expect(finished).toMatchObject({ finished: true, outcome: "succeeded", recorded: true });
    expect(finished.files).toHaveLength(2);

    const proposed = await b.call("propose_pull_request", {
      runId,
      title: "Ajoute l'export CSV des commandes",
      body: "Ajoute `exportOrdersCsv` et son test.",
    });
    expect(proposed.ok).toBe(true);
    // Le modèle ne voit que le résumé ; la proposition complète part vers le front.
    expect(proposed.data).toMatchObject({ proposed: true });
    const proposal = proposed.proposal;
    if (!proposal) throw new Error("proposition absente");
    expect(proposal).toMatchObject({
      agentId: "castor",
      tool: "propose_pull_request",
      operation: "castor.open_pull_request",
      warning: "Vérifiez le diff d'abord.",
      call: { method: "POST", path: "/api/agent-runs/run_1/create-pr" },
      preview: {
        files: [expect.objectContaining({ path: "src/orders.js" }), expect.objectContaining({ path: "test/csv.test.js", operation: "create" })],
        facts: { branch: "agent/card-101-ajouter-un-export-csv-des-commandes", base: "main", baseCommit: "c0ffee1", repository: "acme/shop" },
      },
    });
    expect(proposal.preview?.diff).toContain("+export function exportOrdersCsv");
    expect(proposal.summary).toMatch(/pull request/);
    // Le Pod n'a rien ouvert.
    expect(b.mock.state.pullRequests).toHaveLength(0);

    // Le front exécute l'appel exact, avec la session de l'utilisateur, après « Confirmer ».
    const response = await confirm(b, ALICE_SESSION_TOKEN, proposal);
    expect(response.status).toBe(201);
    expect(b.mock.state.pullRequests).toEqual([
      expect.objectContaining({
        branch: "agent/card-101-ajouter-un-export-csv-des-commandes",
        base: "main",
        baseCommit: "c0ffee1",
        files: ["src/orders.js", "test/csv.test.js"],
        openedBy: "u-alice",
      }),
    ]);
    expect(b.mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "succeeded", reason: "finished" })]);
  });

  it("refuse une PR sans modification, et une PR dont le diff a changé depuis la proposition", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("finish_run", { runId, summary: "Rien à faire.", status: "complete" }));
    expectError(await b.call("propose_pull_request", { runId, title: "Rien", body: "Rien" }), "EMPTY_DIFF");

    const c = bench();
    const other = await openRun(c, 101);
    data(await c.call("apply_patch", { runId: other, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    data(await c.call("finish_run", { runId: other, summary: "a", status: "complete" }));
    const proposed = await c.call("propose_pull_request", { runId: other, title: "Ajoute a", body: "a" });
    if (!proposed.proposal) throw new Error("proposition absente");
    c.mock.state.runs[0]!.files["src/a.js"] = "b\n";
    const response = await confirm(c, ALICE_SESSION_TOKEN, proposed.proposal);
    expect(response).toMatchObject({ status: 409, body: { code: "DIFF_CHANGED" } });
  });

  it("un diff imprécis est rejeté par Orqea et l'agent est invité à relire le fichier", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    const diff = "--- a/src/orders.js\n+++ b/src/orders.js\n@@ -1,1 +1,1 @@\n-export function nexistePas() {\n+export function x() {\n";
    const result = await b.call("apply_patch", { runId, path: "src/orders.js", diff });
    expectError(result, "PATCH_REJECTED");
    expect(result.outcome).toBe("invalid_input");
    expect(result.message).toMatch(/relisez le fichier/);
  });

  it("une carte sans dépôt lié : le contexte le dit, et aucun run ne s'ouvre", async () => {
    const b = bench();
    const context = data(await b.call("get_code_context", { taskId: 102 }));
    expect(context).toMatchObject({ context: { repository: { linked: false } } });
    expect(context.next).toMatch(/Aucun dépôt/);
    expectError(await b.call("open_run", { taskId: 102 }), "not_found");
    expect(b.mock.state.runs).toHaveLength(0);
  });
});

describe("V2 : plan d'abord", () => {
  it("plan proposé, validé par l'utilisateur (commenté sur la carte), puis code au même commit", async () => {
    const mock = new MockOrqea(standardData());
    const env = { CASTOR_PLAN_FIRST: "on" };
    const first = bench({ mock, env });
    const planRun = await openRun(first, 101);
    expect(mock.state.runs[0]).toMatchObject({ mode: "plan" });
    expectError(await first.call("apply_patch", { runId: planRun, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }), "PLAN_NOT_VALIDATED");
    const planned = await first.call("propose_code_plan", {
      runId: planRun,
      plan: "1. Ajouter exportOrdersCsv dans src/orders.js\n2. Ajouter test/csv.test.js",
      questions: ["Séparateur virgule ou point-virgule ?"],
    });
    const plan = planned.proposal;
    if (!plan) throw new Error("proposition de plan absente");
    expect(plan).toMatchObject({ operation: "castor.validate_plan", tool: "propose_code_plan", call: { path: "/api/agent-runs/run_1/validate-plan" } });
    expect(data(await first.call("finish_run", { runId: planRun, summary: "Plan proposé.", status: "complete" }))).toMatchObject({ outcome: "succeeded" });
    expectError(await first.call("propose_pull_request", { runId: planRun, title: "Titre", body: "y" }), "PLAN_NOT_VALIDATED");
    expect(mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "succeeded", reason: "plan_proposed" })]);

    // Le front valide le plan avec la session de l'utilisateur ; Orqea le commente sur la carte.
    expect((await confirm(first, ALICE_SESSION_TOKEN, plan)).status).toBe(200);
    expect(mock.state.cards.find((candidate) => candidate.id === "101")?.comments.at(-1)).toMatchObject({ author: "Castor, pour Alice" });

    // Nouvelle exécution : la carte porte le plan validé, le run de code repart du même commit.
    mock.state.repos[0]!.head = "c0ffee9";
    mock.state.repos[0]!.commits.c0ffee9 = { ...mock.state.repos[0]!.commits.c0ffee1 };
    const second = bench({ mock, env });
    const context = data(await second.call("get_code_context", { taskId: 101 }));
    expect(context.context).toMatchObject({ castorPlan: { status: "validated" } });
    const codeRun = await openRun(second, 101);
    expect(mock.state.runs.find((run) => run.id === codeRun)).toMatchObject({ mode: "code", baseCommit: "c0ffee1", planStatus: "validated" });
    data(await second.call("apply_patch", { runId: codeRun, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    expectError(await second.call("propose_code_plan", { runId: codeRun, plan: "autre" }), "INVALID_ARGUMENT");
    data(await second.call("finish_run", { runId: codeRun, summary: "Fait selon le plan.", status: "complete" }));
    const pr = await second.call("propose_pull_request", { runId: codeRun, title: "Export CSV", body: "Selon le plan validé." });
    expect(pr.ok).toBe(true);
  });

  it("le Pod ne peut pas valider un plan à la place de l'utilisateur", async () => {
    const b = bench({ env: { CASTOR_PLAN_FIRST: "on" } });
    const runId = await openRun(b, 101);
    const planned = await b.call("propose_code_plan", { runId, plan: "Plan" });
    if (!planned.proposal) throw new Error("proposition absente");
    const response = await confirm(b, ALICE_POD_TOKEN, planned.proposal);
    expect(response).toMatchObject({ status: 403, body: { code: "TOKEN_SCOPE" } });
    expect(b.mock.state.plans[0]?.status).toBe("proposed");
  });
});

describe("V3 : lecture d'un run de CI", () => {
  it("rend les échecs analysés, compte les corrections de niveau 1 et dit comment ouvrir la réparation", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    const ci = data(await b.call("get_ci_run", { taskId: 101, ciRunId: "ci-1" }));
    expect(ci).toMatchObject({
      ciRun: { id: "ci-1", conclusion: "failure", branch: "agent/card-101-ajouter-un-export-csv", headCommit: "c0ffee2" },
      level1: 1,
      repair: { possible: true, files: ["src/orders.js"], catalogIds: ["lint.trailing_whitespace"] },
    });
    expect(ci.failures).toEqual([expect.objectContaining({ fix: expect.objectContaining({ catalogId: "lint.trailing_whitespace" }) })]);
    // get_ci_run ne fait que lire : aucun run n'est ouvert.
    expect(b.mock.state.runs).toHaveLength(0);
    const opened = data(await b.call("open_run", { taskId: 101, ciRunId: "ci-1" }));
    expect(opened).toMatchObject({
      run: { mode: "ci_fix", branch: "agent/card-101-ajouter-un-export-csv", baseCommit: "c0ffee2" },
      repair: { files: ["src/orders.js"], catalogIds: ["lint.trailing_whitespace"] },
    });
  });

  it("n'est pas déclaré sans la configuration, et la réparation ne s'ouvre pas sans elle", async () => {
    const b = bench({ tools: ["get_task", "get_code_context", "open_run"] });
    expectError(await b.call("get_ci_run", { taskId: 101, ciRunId: "ci-1" }), "unknown_tool");
    expectError(await b.call("open_run", { taskId: 101, ciRunId: "ci-1" }), "INVALID_ARGUMENT");
    expect(b.mock.state.runs).toHaveLength(0);
  });
});

describe("contrat servi en HTTP", () => {
  it("le client du socle lit le contexte et ouvre un run sur un vrai serveur ; un jeton inconnu est refusé", async () => {
    const mock = new MockOrqea(standardData());
    const server = await mock.listen();
    try {
      const orqea = new OrqeaClient({ baseUrl: server.url, timeoutMs: 5_000 });
      const ctx = createUserContext({ token: ALICE_POD_TOKEN, user: { id: "u-alice" }, agentId: "castor" });
      const context = await orqea.reader(ctx).get("castorTaskContext", { taskId: 101 });
      expect(context).toMatchObject({ context: { taskId: "101", repository: { linked: true } } });
      const run = await orqea.workspaceWriter(ctx).post("castorOpenRun", {}, { taskId: "101", mode: "code" });
      expect(run).toMatchObject({ run: { id: "run_1", mode: "code" } });
      const anonymous = createUserContext({ token: "inconnu-0123456789", user: { id: "u-x" }, agentId: "castor" });
      await expect(orqea.reader(anonymous).get("castorTaskContext", { taskId: 101 })).rejects.toMatchObject({ code: "unauthorized", status: 401 });
      await expect(orqea.reader(ctx).get("castorTaskContext", { taskId: 201 })).rejects.toMatchObject({ code: "not_found" });

      // Le même parcours par les outils, sur ce serveur HTTP.
      const b = castorBench({ mock, token: ALICE_POD_TOKEN, userId: "u-alice" });
      expect((await b.call("get_code_context", { taskId: 101 })).ok).toBe(true);
    } finally {
      await server.close();
    }
  });
});
