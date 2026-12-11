/**
 * V2, le plan d'abord (`CASTOR_PLAN_FIRST`) : Castor rend un plan sous forme de proposition, le
 * plan n'est commenté sur la carte qu'après « Valider le plan », et le code ne vient qu'ensuite.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Proposal } from "@pod/proposals";
import { castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { ALICE_POD_TOKEN, ALICE_SESSION_TOKEN, BRUNO_POD_TOKEN, BRUNO_SESSION_TOKEN, MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.ts";
import { defineCastor } from "../agent.ts";
import { bench, confirm, createFileDiff, data, expectError, openRun, type Bench } from "./helpers.ts";

const PLAN_FIRST = { CASTOR_PLAN_FIRST: "on" };
const PLAN_TEXT = "1. Ajouter exportOrdersCsv dans src/orders.js\n2. Ajouter test/csv.test.js";

async function proposePlan(b: Bench, runId: string, plan = PLAN_TEXT, questions: string[] = []): Promise<Proposal> {
  const result = await b.call("propose_code_plan", { runId, plan, questions });
  if (!result.ok || !result.proposal) throw new Error(`proposition de plan absente : ${result.content}`);
  return result.proposal;
}

const comments = (b: Bench, taskId = "101") => b.mock.state.cards.find((card) => card.id === taskId)?.comments ?? [];

describe("V2 : outils et prompt", () => {
  it("propose_code_plan n'est déclaré qu'avec CASTOR_PLAN_FIRST", () => {
    expect(defineCastor(castor.loadCastorConfig(PLAN_FIRST)).tools).toContain("propose_code_plan");
    expect(defineCastor(castor.loadCastorConfig({})).tools).not.toContain("propose_code_plan");
  });

  it("le prompt explique le plan d'abord : les trois états, « Valider le plan », pas de code avant", () => {
    const prompt = readFileSync(fileURLToPath(new URL("../prompt.md", import.meta.url)), "utf8");
    const section = prompt.slice(prompt.indexOf("## Plan d'abord"), prompt.indexOf("## Réparation de CI"));
    expect(section.length).toBeGreaterThan(200);
    for (const expected of ["propose_code_plan", "« Valider le plan »", "`none`", "`proposed`", "`validated`", "PLAN_NOT_VALIDATED", "remplace", "open_run"]) {
      expect(section).toContain(expected);
    }
    expect(prompt).toMatch(/`PLAN_NOT_VALIDATED` :/);
  });

  it("get_code_context donne la marche à suivre selon l'état du plan, seulement en plan d'abord", async () => {
    const off = data(await bench().call("get_code_context", { taskId: 101 }));
    expect(off).not.toHaveProperty("planFirst");

    const b = bench({ env: PLAN_FIRST });
    expect(data(await b.call("get_code_context", { taskId: 101 }))).toMatchObject({
      planFirst: castor.PLAN_FIRST_GUIDANCE.none,
      context: { castorPlan: { status: "none" } },
    });
    const proposal = await proposePlan(b, await openRun(b, 101));
    expect(data(await b.call("get_code_context", { taskId: 101 }))).toMatchObject({
      planFirst: castor.PLAN_FIRST_GUIDANCE.proposed,
      context: { castorPlan: { status: "proposed", text: PLAN_TEXT } },
    });
    expect((await confirm(b, ALICE_SESSION_TOKEN, proposal)).status).toBe(200);
    expect(data(await b.call("get_code_context", { taskId: 101 }))).toMatchObject({
      planFirst: castor.PLAN_FIRST_GUIDANCE.validated,
      context: { castorPlan: { status: "validated", text: PLAN_TEXT } },
    });
  });

  it("la marche à suivre est un texte fixe : rien de la carte n'y entre", () => {
    for (const text of Object.values(castor.PLAN_FIRST_GUIDANCE)) {
      expect(text).toMatch(/plan/i);
      expect(text).not.toMatch(/\$\{|<|>/);
    }
  });
});

describe("V2 : avant la validation, aucune écriture", () => {
  it("lecture possible ; apply_patch et propose_pull_request refusés ; rien n'est écrit ni commenté", async () => {
    const b = bench({ env: PLAN_FIRST });
    const before = structuredClone(comments(b));
    const opened = data(await b.call("open_run", { taskId: 101 }));
    expect(opened.run).toMatchObject({ mode: "plan", planStatus: "none" });
    const runId = (opened.run as { runId: string }).runId;
    data(await b.call("list_tree", { runId }));
    expect(data(await b.call("read_file", { runId, path: "src/orders.js" }))).toMatchObject({ path: "src/orders.js" });

    expectError(await b.call("apply_patch", { runId, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }), "PLAN_NOT_VALIDATED");
    const proposal = await proposePlan(b, runId, PLAN_TEXT, ["Séparateur virgule ou point-virgule ?"]);
    expectError(await b.call("apply_patch", { runId, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }), "PLAN_NOT_VALIDATED");
    data(await b.call("finish_run", { runId, summary: "Plan proposé.", status: "partial" }));
    expectError(await b.call("propose_pull_request", { runId, title: "Titre", body: "Corps" }), "PLAN_NOT_VALIDATED");

    // Aucune écriture dans la copie de travail, aucune PR, rien sur la carte.
    const run = b.mock.state.runs[0];
    if (!run) throw new Error("run absent");
    expect(b.mock.runDiff(run).files).toEqual([]);
    expect(b.mock.state.pullRequests).toEqual([]);
    expect(comments(b)).toEqual(before);
    expect(b.proposals.map((p) => p.operation)).toEqual(["castor.validate_plan"]);
    expect(proposal).toMatchObject({ operation: "castor.validate_plan" });
  });

  it("la proposition est l'appel exact du front, avec un aperçu complet et un avertissement", async () => {
    const b = bench({ env: PLAN_FIRST });
    const proposal = await proposePlan(b, await openRun(b, 101), PLAN_TEXT, ["Séparateur ?"]);
    const plan = b.mock.state.plans[0];
    if (!plan) throw new Error("plan absent");
    expect(proposal).toMatchObject({
      operation: "castor.validate_plan",
      agentId: "castor",
      tool: "propose_code_plan",
      call: {
        method: "POST",
        path: `/api/agent-runs/${plan.runId}/validate-plan`,
        body: { planId: plan.planId, planDigest: plan.digest },
      },
      preview: {
        text: `${PLAN_TEXT}\n\n**Questions**\n- Séparateur ?`,
        facts: { taskId: "101", repository: "acme/shop", branch: expect.stringMatching(/^agent\/card-101-/), baseCommit: plan.baseCommit },
      },
      warning: expect.stringContaining("commenté sur la carte"),
    });
  });

  it("finish_run d'un run de plan : réussi si un plan est proposé, partiel sinon", async () => {
    const proposed = bench({ env: PLAN_FIRST });
    const planRun = await openRun(proposed, 101);
    await proposePlan(proposed, planRun);
    expect(data(await proposed.call("finish_run", { runId: planRun, summary: "Plan.", status: "complete" }))).toMatchObject({ outcome: "succeeded" });
    expect(proposed.mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "succeeded", reason: "plan_proposed" })]);

    const empty = bench({ env: PLAN_FIRST });
    const emptyRun = await openRun(empty, 101);
    expect(data(await empty.call("finish_run", { runId: emptyRun, summary: "Rien.", status: "complete" }))).toMatchObject({ outcome: "partial" });
    expect(empty.mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "partial", reason: "finished_partial" })]);
  });

  it("un plan qui contient un secret est refusé, avant tout appel à Orqea", async () => {
    const b = bench({ env: PLAN_FIRST });
    const secret = `1. Utiliser le jeton ghp_${"a1B2c3D4e5".repeat(4)}`;
    const requests = b.mock.state.requests.length;
    expectError(await b.call("propose_code_plan", { runId: "run_1", plan: secret }), "INVALID_ARGUMENT");
    expectError(await b.call("propose_code_plan", { runId: "run_1", plan: "Plan", questions: [`Bearer ${"x".repeat(24)} ?`] }), "INVALID_ARGUMENT");
    expect(b.mock.state.requests.length).toBe(requests);
    expect(b.mock.state.plans).toEqual([]);
  });

  it("les journaux ne contiennent ni le plan ni les questions", async () => {
    const b = bench({ env: PLAN_FIRST });
    const runId = await openRun(b, 101);
    await proposePlan(b, runId, "PLAN-TRES-PARTICULIER-42", ["QUESTION-TRES-PARTICULIERE-43"]);
    data(await b.call("finish_run", { runId, summary: "RESUME-PARTICULIER-44", status: "partial" }));
    const log = b.logger.lines.join("\n");
    expect(log).not.toContain("PLAN-TRES-PARTICULIER-42");
    expect(log).not.toContain("QUESTION-TRES-PARTICULIERE-43");
    expect(log).not.toContain("RESUME-PARTICULIER-44");
  });
});

describe("V2 : validation par l'utilisateur", () => {
  it("seule la session de l'utilisateur valide ; le plan est alors commenté « Castor, pour Alice », une seule fois", async () => {
    const b = bench({ env: PLAN_FIRST });
    const proposal = await proposePlan(b, await openRun(b, 101));
    const before = comments(b).length;

    expect((await confirm(b, ALICE_POD_TOKEN, proposal)).status).toBe(403);
    expect((await confirm(b, BRUNO_SESSION_TOKEN, proposal)).status).toBe(404);
    expect(comments(b)).toHaveLength(before);

    const validated = await confirm(b, ALICE_SESSION_TOKEN, proposal);
    expect(validated).toMatchObject({ status: 200, body: { plan: { status: "validated" } } });
    expect(comments(b)).toHaveLength(before + 1);
    expect(comments(b).at(-1)).toMatchObject({ author: "Castor, pour Alice", text: PLAN_TEXT });

    // Double clic : rien n'est commenté une deuxième fois.
    expect((await confirm(b, ALICE_SESSION_TOKEN, proposal)).status).toBe(200);
    expect(comments(b)).toHaveLength(before + 1);
  });

  it("un plan remplacé par un plan plus récent ne peut plus être validé ; une empreinte modifiée non plus", async () => {
    const mock = new MockOrqea(standardData());
    const first = bench({ mock, env: PLAN_FIRST });
    const firstRun = await openRun(first, 101);
    const old = await proposePlan(first, firstRun, "Ancien plan");
    data(await first.call("finish_run", { runId: firstRun, summary: "Plan.", status: "partial" }));

    const second = bench({ mock, env: PLAN_FIRST });
    expect(data(await second.call("get_code_context", { taskId: 101 }))).toMatchObject({ context: { castorPlan: { status: "proposed" } } });
    const fresh = await proposePlan(second, await openRun(second, 101), "Nouveau plan");
    expect(mock.state.plans.map((plan) => plan.status)).toEqual(["superseded", "proposed"]);
    expect(data(await second.call("get_code_context", { taskId: 101 }))).toMatchObject({
      context: { castorPlan: { status: "proposed", text: "Nouveau plan" } },
    });

    expect(await confirm(second, ALICE_SESSION_TOKEN, old)).toMatchObject({ status: 409, body: { code: "PLAN_CHANGED" } });
    const tampered = { call: { ...fresh.call, body: { ...(fresh.call.body ?? {}), planDigest: "0".repeat(16) } } };
    expect(await confirm(second, ALICE_SESSION_TOKEN, tampered)).toMatchObject({ status: 409, body: { code: "PLAN_CHANGED" } });
    expect(comments(second).some((comment) => comment.author.startsWith("Castor"))).toBe(false);

    expect((await confirm(second, ALICE_SESSION_TOKEN, fresh)).status).toBe(200);
    expect(comments(second).at(-1)).toMatchObject({ text: "Nouveau plan" });
  });

  it("après validation : code au commit du plan, propose_code_plan refusé, PR proposée", async () => {
    const mock = new MockOrqea(standardData());
    const planner = bench({ mock, env: PLAN_FIRST });
    const planRun = await openRun(planner, 101);
    const proposal = await proposePlan(planner, planRun);
    const planCommit = mock.state.runs[0]?.baseCommit;
    data(await planner.call("finish_run", { runId: planRun, summary: "Plan.", status: "partial" }));
    expect((await confirm(planner, ALICE_SESSION_TOKEN, proposal)).status).toBe(200);

    // Le dépôt avance entre-temps : le code repart quand même du commit lu par le plan.
    const repo = mock.state.repos.find((candidate) => candidate.id === "r-shop");
    if (!repo?.commits[repo.head]) throw new Error("dépôt absent");
    repo.commits.c0ffee9 = { ...repo.commits[repo.head], "src/orders.js": "// changé ailleurs\n" };
    repo.head = "c0ffee9";

    const coder = bench({ mock, env: PLAN_FIRST });
    const opened = data(await coder.call("open_run", { taskId: 101 }));
    expect(opened.run).toMatchObject({ mode: "code", planStatus: "validated", baseCommit: planCommit });
    const codeRun = (opened.run as { runId: string }).runId;
    data(await coder.call("apply_patch", { runId: codeRun, path: "test/csv.test.js", diff: createFileDiff("test/csv.test.js", ["// test"]) }));
    expectError(await coder.call("propose_code_plan", { runId: codeRun, plan: "Autre plan" }), "INVALID_ARGUMENT");
    data(await coder.call("finish_run", { runId: codeRun, summary: "Fait selon le plan.", status: "complete" }));
    const pr = await coder.call("propose_pull_request", { runId: codeRun, title: "Export CSV", body: "Selon le plan validé." });
    expect(pr.proposal?.operation).toBe("castor.open_pull_request");
  });
});

describe("V2 : cloisonnement des plans", () => {
  it("le plan de Bruno sur une carte partagée ne vaut pas pour Alice", async () => {
    const mock = new MockOrqea(standardData());
    const bruno = bench({ mock, token: BRUNO_POD_TOKEN, userId: "u-bruno", env: PLAN_FIRST });
    const proposal = await proposePlan(bruno, await openRun(bruno, 105), "Plan de Bruno");
    expect((await mock.transportFor(BRUNO_SESSION_TOKEN).request({ method: "POST", path: proposal.call.path, body: proposal.call.body ?? undefined })).status).toBe(200);
    const brunoPlan = mock.state.plans[0];
    if (!brunoPlan) throw new Error("plan absent");

    // Alice ne voit pas le plan de Bruno et repart en mode plan.
    const alice = bench({ mock, env: PLAN_FIRST });
    const context = data(await alice.call("get_code_context", { taskId: 105 }));
    expect(context).toMatchObject({ planFirst: castor.PLAN_FIRST_GUIDANCE.none, context: { castorPlan: { status: "none" } } });
    const aliceRun = await openRun(alice, 105);
    expect(mock.state.runs.find((run) => run.id === aliceRun)).toMatchObject({ mode: "plan", userId: "u-alice" });
    expectError(await alice.call("apply_patch", { runId: aliceRun, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }), "PLAN_NOT_VALIDATED");
    // Le run de Bruno est introuvable pour Alice.
    expectError(await alice.call("list_tree", { runId: brunoPlan.runId }), "not_found");

    // Même en forçant l'identifiant du plan de Bruno, Orqea refuse d'ouvrir un run de code pour Alice.
    const forced = await mock.transportFor(ALICE_POD_TOKEN).request({
      method: "POST",
      path: "/api/mcp/castor/runs",
      body: { taskId: 105, mode: "code", planId: brunoPlan.planId },
    });
    expect(forced).toMatchObject({ status: 409, body: { code: "PLAN_NOT_VALIDATED" } });
  });

  it("un plan ne s'enregistre que sur un run ouvert de l'utilisateur, d'une carte accessible et non chiffrée", async () => {
    const b = bench({ env: PLAN_FIRST });
    expectError(await b.call("propose_code_plan", { runId: "run_404", plan: "Plan" }), "not_found");
    expectError(await b.call("open_run", { taskId: 201 }), "not_found");
    expectError(await b.call("open_run", { taskId: 104 }), "ENCRYPTED_BOARD");
    expectError(await b.call("get_code_context", { taskId: 104 }), "ENCRYPTED_BOARD");
    expect(b.mock.state.plans).toEqual([]);
  });
});

describe("V1 sans le plan d'abord", () => {
  it("le comportement V1 est inchangé : run de code direct, pas de marche à suivre", async () => {
    const b = bench();
    const context = data(await b.call("get_code_context", { taskId: 101 }));
    expect(context).not.toHaveProperty("planFirst");
    const opened = data(await b.call("open_run", { taskId: 101 }));
    expect(opened.run).toMatchObject({ mode: "code", planStatus: "none" });
    const runId = (opened.run as { runId: string }).runId;
    data(await b.call("apply_patch", { runId, path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    expect(b.mock.state.requests.some((request) => request.path.endsWith("/plan"))).toBe(false);
  });
});
