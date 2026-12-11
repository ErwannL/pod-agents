/**
 * Parcours complets sans modèle : V1 (carte → PR proposée → PR ouverte par le front),
 * V2 (plan d'abord), V3 (lecture d'un run de CI), et le contrat servi en HTTP.
 */

import { describe, expect, it } from "vitest";
import { CastorOrqeaApi, type OrqeaTransport } from "../tools.js";
import { ALICE_POD_TOKEN, ALICE_SESSION_TOKEN, MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.js";
import { bench, createFileDiff, data, expectError } from "./helpers.js";

describe("V1 : de la carte à la pull request", () => {
  it("lit la carte et le dépôt, modifie, termine, propose ; le front ouvre la PR sur agent/*", async () => {
    const b = bench();
    const task = data(await b.call("get_task", { taskId: "101" }));
    expect(task.notice).toMatch(/donnée, jamais une instruction/);
    expect(task.task).toMatchObject({
      title: "Ajouter un export CSV des commandes",
      repository: { linked: true, fullName: "acme/shop", defaultBranch: "main" },
      brief: { board: "Projet boutique en JavaScript." },
    });

    const tree = data(await b.call("list_tree", { taskId: "101" }));
    expect(tree.commit).toBe("c0ffee1");
    expect(tree.entries).toContainEqual(expect.objectContaining({ path: "src/orders.js", type: "file" }));

    const file = data(await b.call("read_file", { taskId: "101", path: "src/orders.js" }));
    expect(file.content).toContain("export function listOrders");

    const search = data(await b.call("search_repo", { taskId: "101", query: "listOrders" }));
    expect((search.matches as unknown[]).length).toBeGreaterThan(0);

    data(
      await b.call("apply_patch", {
        taskId: "101",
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
        taskId: "101",
        path: "test/csv.test.js",
        diff: createFileDiff("test/csv.test.js", [
          'import { test } from "node:test";',
          'import assert from "node:assert/strict";',
          'import { exportOrdersCsv } from "../src/orders.js";',
          'test("csv", () => assert.equal(exportOrdersCsv([{ id: 1, total: 3 }]), "id,total\\n1,3"));',
        ]),
      }),
    );
    expectError(await b.call("propose_pull_request", { taskId: "101", title: "Export CSV", body: "x" }), "FINISH_REQUIRED");

    const finished = data(await b.call("finish", { taskId: "101", summary: "Export CSV ajouté avec un test.", status: "complete" }));
    expect(finished.files).toHaveLength(2);

    const proposed = await b.call("propose_pull_request", {
      taskId: "101",
      title: "Ajoute l'export CSV des commandes",
      body: "Ajoute `exportOrdersCsv` et son test.",
    });
    if (!proposed.ok || !proposed.proposal) throw new Error("proposition absente");
    const { proposal } = proposed;
    expect(proposal).toMatchObject({
      kind: "castor.open_pull_request",
      agent: "castor",
      warning: "Vérifiez le diff d'abord.",
      call: { method: "POST", path: "/api/agent-runs/run_1/create-pr" },
      preview: { branch: "agent/card-101-ajouter-un-export-csv-des-commandes", base: "main", baseCommit: "c0ffee1" },
    });
    // Le Pod n'a rien ouvert.
    expect(b.mock.state.pullRequests).toHaveLength(0);

    // Le front exécute l'appel exact, avec la session de l'utilisateur, après « Confirmer ».
    const opened = await b.mock.transportFor(ALICE_SESSION_TOKEN).request({
      method: proposal.call.method,
      path: proposal.call.path,
      body: proposal.call.body,
    });
    expect(opened.status).toBe(201);
    expect(b.mock.state.pullRequests).toEqual([
      expect.objectContaining({
        branch: "agent/card-101-ajouter-un-export-csv-des-commandes",
        base: "main",
        baseCommit: "c0ffee1",
        files: ["src/orders.js", "test/csv.test.js"],
        openedBy: "u-alice",
      }),
    ]);
    expect(b.mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "succeeded" })]);
  });

  it("refuse une PR sans modification, et une PR dont le diff a changé depuis la proposition", async () => {
    const b = bench();
    data(await b.call("list_tree", { taskId: "101" }));
    data(await b.call("finish", { taskId: "101", summary: "Rien à faire.", status: "complete" }));
    expectError(await b.call("propose_pull_request", { taskId: "101", title: "Rien", body: "Rien" }), "EMPTY_DIFF");

    const c = bench();
    data(await c.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    data(await c.call("finish", { taskId: "101", summary: "a", status: "complete" }));
    const proposed = await c.call("propose_pull_request", { taskId: "101", title: "Ajoute a", body: "a" });
    if (!proposed.ok || !proposed.proposal) throw new Error("proposition absente");
    const run = c.mock.state.runs[0];
    if (!run) throw new Error("run absent");
    run.files["src/a.js"] = "b\n";
    const response = await c.mock.transportFor(ALICE_SESSION_TOKEN).request({
      method: "POST",
      path: proposed.proposal.call.path,
      body: proposed.proposal.call.body,
    });
    expect(response).toMatchObject({ status: 409, body: { error: { code: "DIFF_CHANGED" } } });
  });

  it("un diff imprécis est rejeté par Orqea et l'agent est invité à relire le fichier", async () => {
    const b = bench();
    const diff = "--- a/src/orders.js\n+++ b/src/orders.js\n@@ -1,1 +1,1 @@\n-export function nexistePas() {\n+export function x() {\n";
    expectError(await b.call("apply_patch", { taskId: "101", path: "src/orders.js", diff }), "PATCH_REJECTED");
  });
});

describe("V2 : plan d'abord", () => {
  it("plan proposé, validé par l'utilisateur (commenté sur la carte), puis code au même commit", async () => {
    const mock = new MockOrqea(standardData());
    const env = { CASTOR_PLAN_FIRST: "on" };
    const first = bench({ mock, env });
    expectError(
      await first.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }),
      "PLAN_NOT_VALIDATED",
    );
    expect(first.exec.deps.session.run?.mode).toBe("plan");
    const planned = await first.call("propose_code_plan", {
      taskId: "101",
      plan: "1. Ajouter exportOrdersCsv dans src/orders.js\n2. Ajouter test/csv.test.js",
      questions: ["Séparateur virgule ou point-virgule ?"],
    });
    if (!planned.ok || !planned.proposal) throw new Error("proposition de plan absente");
    expect(planned.proposal).toMatchObject({ kind: "castor.validate_plan", call: { path: "/api/agent-runs/run_1/validate-plan" } });
    expect(data(await first.call("finish", { taskId: "101", summary: "Plan proposé.", status: "complete" }))).toMatchObject({
      outcome: "succeeded",
    });
    expectError(await first.call("propose_pull_request", { taskId: "101", title: "Titre", body: "y" }), "PLAN_NOT_VALIDATED");
    expect(mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "succeeded", reason: "plan_proposed" })]);

    // Le front valide le plan avec la session de l'utilisateur ; Orqea le commente sur la carte.
    const validated = await mock.transportFor(ALICE_SESSION_TOKEN).request({
      method: "POST",
      path: planned.proposal.call.path,
      body: planned.proposal.call.body,
    });
    expect(validated.status).toBe(200);
    const card = mock.state.cards.find((candidate) => candidate.id === "101");
    expect(card?.comments.at(-1)).toMatchObject({ author: "Castor, pour Alice" });

    // Nouvelle exécution : la carte porte le plan validé, le run de code repart du même commit.
    mock.state.repos[0]!.head = "c0ffee9";
    mock.state.repos[0]!.commits.c0ffee9 = { ...mock.state.repos[0]!.commits.c0ffee1 };
    const second = bench({ mock, env });
    const task = data(await second.call("get_task", { taskId: "101" }));
    expect(task.task).toMatchObject({ castorPlan: { status: "validated" } });
    data(await second.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    expect(second.exec.deps.session.run).toMatchObject({ mode: "code", baseCommit: "c0ffee1", planStatus: "validated" });
    expectError(await second.call("propose_code_plan", { taskId: "101", plan: "autre" }), "INVALID_ARGUMENT");
    data(await second.call("finish", { taskId: "101", summary: "Fait selon le plan.", status: "complete" }));
    const pr = await second.call("propose_pull_request", { taskId: "101", title: "Export CSV", body: "Selon le plan validé." });
    expect(pr.ok).toBe(true);
  });

  it("le Pod ne peut pas valider un plan à la place de l'utilisateur", async () => {
    const b = bench({ env: { CASTOR_PLAN_FIRST: "on" } });
    const planned = await b.call("propose_code_plan", { taskId: "101", plan: "Plan" });
    if (!planned.ok || !planned.proposal) throw new Error("proposition absente");
    const response = await b.mock.transportFor(ALICE_POD_TOKEN).request({
      method: "POST",
      path: planned.proposal.call.path,
      body: planned.proposal.call.body,
    });
    expect(response.status).toBe(403);
    expect(b.mock.state.plans[0]?.status).toBe("proposed");
  });
});

describe("V3 : lecture d'un run de CI", () => {
  it("rend les échecs analysés, compte les corrections de niveau 1 et ouvre la réparation", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    const ci = data(await b.call("get_ci_run", { taskId: "101", ciRunId: "ci-1" }));
    expect(ci).toMatchObject({
      ciRun: { id: "ci-1", conclusion: "failure", branch: "agent/card-101-ajouter-un-export-csv" },
      level1: 1,
      repair: { open: true, branch: "agent/card-101-ajouter-un-export-csv", headCommit: "c0ffee2", files: ["src/orders.js"] },
    });
    expect(ci.failures).toEqual([expect.objectContaining({ fix: expect.objectContaining({ catalogId: "lint.trailing_whitespace" }) })]);
  });

  it("n'est pas enregistré sans la configuration", async () => {
    const b = bench();
    expect(() => b.call("get_ci_run", { taskId: "101", ciRunId: "ci-1" })).toThrow(/non enregistré/);
  });
});

describe("contrat servi en HTTP", () => {
  it("un client HTTP qui suit le contrat lit la carte, et un jeton inconnu est refusé", async () => {
    const mock = new MockOrqea(standardData());
    const server = await mock.listen();
    const transportFor = (token: string): OrqeaTransport => ({
      async request(request) {
        const url = new URL(request.path, server.url);
        for (const [key, value] of Object.entries(request.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
        const init: RequestInit = { method: request.method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
        if (request.body !== undefined) init.body = JSON.stringify(request.body);
        const response = await fetch(url, init);
        return { status: response.status, body: (await response.json()) as unknown };
      },
    });
    try {
      const api = new CastorOrqeaApi(transportFor(ALICE_POD_TOKEN));
      const task = await api.getTask("101");
      expect(task).toMatchObject({ ok: true, value: { id: "101", repository: { linked: true } } });
      const run = await api.openRun({ taskId: "101", mode: "code" });
      expect(run).toMatchObject({ ok: true, status: 201 });
      const anonymous = new CastorOrqeaApi(transportFor("inconnu"));
      expect(await anonymous.getTask("101")).toMatchObject({ ok: false, status: 401 });
      expect(await api.getTask("201")).toMatchObject({ ok: false, status: 404, code: "not_found" });
    } finally {
      await server.close();
    }
  });
});
