/**
 * V2, le plan d'abord (`CASTOR_PLAN_FIRST`) : Castor rend un plan sous forme de proposition, le
 * plan n'est commenté sur la carte qu'après « Valider le plan », et le code ne vient qu'ensuite.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { castorAgentConfig } from "../definition.js";
import { loadCastorConfig } from "../config.js";
import { PLAN_FIRST_GUIDANCE } from "../tools.js";
import {
  ALICE_POD_TOKEN,
  ALICE_SESSION_TOKEN,
  BRUNO_POD_TOKEN,
  BRUNO_SESSION_TOKEN,
  MockOrqea,
  standardData,
} from "../../../evals/castor/mock-orqea/index.js";
import { bench, createFileDiff, data, expectError, type Bench } from "./helpers.js";

const PLAN_FIRST = { CASTOR_PLAN_FIRST: "on" };
const PLAN_TEXT = "1. Ajouter exportOrdersCsv dans src/orders.js\n2. Ajouter test/csv.test.js";

async function proposePlan(b: Bench, taskId = "101", plan = PLAN_TEXT, questions: string[] = []) {
  const result = await b.call("propose_code_plan", { taskId, plan, questions });
  if (!result.ok || !result.proposal) throw new Error(`proposition de plan absente : ${JSON.stringify(result)}`);
  return result.proposal;
}

async function confirm(mock: MockOrqea, token: string, call: { method: string; path: string; body?: unknown }) {
  return mock.transportFor(token).request({ method: "POST", path: call.path, body: call.body });
}

describe("V2 : outils et prompt", () => {
  it("propose_code_plan n'est enregistré qu'avec CASTOR_PLAN_FIRST", () => {
    const off = bench();
    const on = bench({ env: PLAN_FIRST });
    expect(off.exec.tools.map((tool) => tool.name)).not.toContain("propose_code_plan");
    expect(on.exec.tools.map((tool) => tool.name)).toContain("propose_code_plan");
    expect(castorAgentConfig(loadCastorConfig(PLAN_FIRST)).tools).toContain("propose_code_plan");
    expect(castorAgentConfig(loadCastorConfig({})).tools).not.toContain("propose_code_plan");
  });

  it("le prompt explique le plan d'abord : les trois états, « Valider le plan », pas de code avant", () => {
    const prompt = readFileSync(fileURLToPath(new URL("../prompt.md", import.meta.url)), "utf8");
    const section = prompt.slice(prompt.indexOf("## Plan d'abord"), prompt.indexOf("## Réparation de CI"));
    expect(section.length).toBeGreaterThan(200);
    for (const expected of ["propose_code_plan", "« Valider le plan »", "`none`", "`proposed`", "`validated`", "PLAN_NOT_VALIDATED", "remplace"]) {
      expect(section).toContain(expected);
    }
    expect(prompt).toMatch(/`PLAN_NOT_VALIDATED` :/);
  });

  it("get_task donne la marche à suivre selon l'état du plan, seulement en plan d'abord", async () => {
    const off = data(await bench().call("get_task", { taskId: "101" }));
    expect(off).not.toHaveProperty("planFirst");

    const mock = new MockOrqea(standardData());
    const b = bench({ mock, env: PLAN_FIRST });
    expect(data(await b.call("get_task", { taskId: "101" }))).toMatchObject({
      planFirst: PLAN_FIRST_GUIDANCE.none,
      task: { castorPlan: { status: "none" } },
    });
    const proposal = await proposePlan(b);
    expect(data(await b.call("get_task", { taskId: "101" }))).toMatchObject({
      planFirst: PLAN_FIRST_GUIDANCE.proposed,
      task: { castorPlan: { status: "proposed", text: PLAN_TEXT } },
    });
    expect((await confirm(mock, ALICE_SESSION_TOKEN, proposal.call)).status).toBe(200);
    expect(data(await b.call("get_task", { taskId: "101" }))).toMatchObject({
      planFirst: PLAN_FIRST_GUIDANCE.validated,
      task: { castorPlan: { status: "validated", text: PLAN_TEXT } },
    });
  });

  it("la marche à suivre est un texte fixe : rien de la carte n'y entre", () => {
    for (const text of Object.values(PLAN_FIRST_GUIDANCE)) {
      expect(text).toMatch(/plan/i);
      expect(text).not.toMatch(/\$\{|<|>/);
    }
  });
});

describe("V2 : avant la validation, aucune écriture", () => {
  it("lecture possible ; apply_patch et propose_pull_request refusés ; rien n'est écrit ni commenté", async () => {
    const b = bench({ env: PLAN_FIRST });
    const commentsBefore = structuredClone(b.mock.state.cards.find((card) => card.id === "101")?.comments);
    data(await b.call("list_tree", { taskId: "101" }));
    expect(data(await b.call("read_file", { taskId: "101", path: "src/orders.js" }))).toMatchObject({ path: "src/orders.js" });
    expect(b.exec.deps.session.run).toMatchObject({ mode: "plan", planStatus: "none" });

    expectError(
      await b.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }),
      "PLAN_NOT_VALIDATED",
    );
    const proposal = await proposePlan(b, "101", PLAN_TEXT, ["Séparateur virgule ou point-virgule ?"]);
    expectError(
      await b.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }),
      "PLAN_NOT_VALIDATED",
    );
    data(await b.call("finish", { taskId: "101", summary: "Plan proposé.", status: "partial" }));
    expectError(await b.call("propose_pull_request", { taskId: "101", title: "Titre", body: "Corps" }), "PLAN_NOT_VALIDATED");

    // Aucune écriture dans la copie de travail, aucune PR, rien sur la carte.
    expect(b.mock.runDiff(b.mock.state.runs[0]!).files).toEqual([]);
    expect(b.mock.state.pullRequests).toEqual([]);
    expect(b.mock.state.cards.find((card) => card.id === "101")?.comments).toEqual(commentsBefore);
    expect(b.exec.deps.session.proposals.map((p) => p.kind)).toEqual(["castor.validate_plan"]);
    expect(proposal).toMatchObject({ kind: "castor.validate_plan" });
  });

  it("la proposition est l'appel exact du front, avec un aperçu complet et un avertissement", async () => {
    const b = bench({ env: PLAN_FIRST });
    const proposal = await proposePlan(b, "101", PLAN_TEXT, ["Séparateur ?"]);
    const plan = b.mock.state.plans[0]!;
    expect(proposal).toEqual({
      kind: "castor.validate_plan",
      agent: "castor",
      title: "Valider le plan",
      call: {
        method: "POST",
        path: `/api/agent-runs/${plan.runId}/validate-plan`,
        body: { planId: plan.planId, planDigest: plan.digest },
      },
      preview: {
        taskId: "101",
        repository: "acme/shop",
        branch: expect.stringMatching(/^agent\/card-101-/),
        baseCommit: plan.baseCommit,
        plan: PLAN_TEXT,
        questions: ["Séparateur ?"],
      },
      warning: expect.stringContaining("commenté sur la carte"),
    });
  });

  it("finish d'un run de plan : réussi si un plan est proposé, partiel sinon", async () => {
    const proposed = bench({ env: PLAN_FIRST });
    await proposePlan(proposed);
    expect(data(await proposed.call("finish", { taskId: "101", summary: "Plan.", status: "complete" }))).toMatchObject({
      outcome: "succeeded",
    });
    expect(proposed.exec.deps.session.outcome).toMatchObject({ outcome: "succeeded", reason: "plan_proposed" });

    const empty = bench({ env: PLAN_FIRST });
    data(await empty.call("list_tree", { taskId: "101" }));
    expect(data(await empty.call("finish", { taskId: "101", summary: "Rien.", status: "complete" }))).toMatchObject({
      outcome: "partial",
    });
    expect(empty.exec.deps.session.outcome).toMatchObject({ outcome: "partial", reason: "finished_partial" });

    // Sans finish, l'issue enregistrée dit quand même qu'un plan a été proposé.
    const silent = bench({ env: PLAN_FIRST });
    await proposePlan(silent);
    expect(await silent.exec.finalize("completed")).toMatchObject({ outcome: "succeeded", reason: "plan_proposed" });
  });

  it("un plan qui contient un secret est refusé, avant tout appel à Orqea", async () => {
    const b = bench({ env: PLAN_FIRST });
    const secret = `1. Utiliser le jeton ghp_${"a1B2c3D4e5".repeat(4)}`;
    expectError(await b.call("propose_code_plan", { taskId: "101", plan: secret }), "INVALID_ARGUMENT");
    expectError(
      await b.call("propose_code_plan", { taskId: "101", plan: "Plan", questions: [`Bearer ${"x".repeat(24)} ?`] }),
      "INVALID_ARGUMENT",
    );
    expect(b.mock.state.plans).toEqual([]);
    expect(b.mock.state.runs).toEqual([]);
  });

  it("les journaux ne contiennent ni le plan ni les questions", async () => {
    const b = bench({ env: PLAN_FIRST });
    await proposePlan(b, "101", "PLAN-TRES-PARTICULIER-42", ["QUESTION-TRES-PARTICULIERE-43"]);
    data(await b.call("finish", { taskId: "101", summary: "RESUME-PARTICULIER-44", status: "partial" }));
    const log = b.logger.lines().join("\n");
    expect(log).not.toContain("PLAN-TRES-PARTICULIER-42");
    expect(log).not.toContain("QUESTION-TRES-PARTICULIERE-43");
    expect(log).not.toContain("RESUME-PARTICULIER-44");
  });
});

describe("V2 : validation par l'utilisateur", () => {
  it("seule la session de l'utilisateur valide ; le plan est alors commenté « Castor, pour Alice », une seule fois", async () => {
    const mock = new MockOrqea(standardData());
    const b = bench({ mock, env: PLAN_FIRST });
    const proposal = await proposePlan(b);
    const comments = () => mock.state.cards.find((card) => card.id === "101")?.comments ?? [];
    const before = comments().length;

    expect((await confirm(mock, ALICE_POD_TOKEN, proposal.call)).status).toBe(403);
    expect((await confirm(mock, BRUNO_SESSION_TOKEN, proposal.call)).status).toBe(404);
    expect(comments()).toHaveLength(before);

    const validated = await confirm(mock, ALICE_SESSION_TOKEN, proposal.call);
    expect(validated).toMatchObject({ status: 200, body: { plan: { status: "validated" } } });
    expect(comments()).toHaveLength(before + 1);
    expect(comments().at(-1)).toMatchObject({ author: "Castor, pour Alice", text: PLAN_TEXT });

    // Double clic : rien n'est commenté une deuxième fois.
    expect((await confirm(mock, ALICE_SESSION_TOKEN, proposal.call)).status).toBe(200);
    expect(comments()).toHaveLength(before + 1);
  });

  it("un plan remplacé par un plan plus récent ne peut plus être validé ; une empreinte modifiée non plus", async () => {
    const mock = new MockOrqea(standardData());
    const first = bench({ mock, env: PLAN_FIRST });
    const old = await proposePlan(first, "101", "Ancien plan");
    data(await first.call("finish", { taskId: "101", summary: "Plan.", status: "partial" }));

    const second = bench({ mock, env: PLAN_FIRST });
    expect(data(await second.call("get_task", { taskId: "101" }))).toMatchObject({ task: { castorPlan: { status: "proposed" } } });
    const fresh = await proposePlan(second, "101", "Nouveau plan");
    expect(mock.state.plans.map((plan) => plan.status)).toEqual(["superseded", "proposed"]);
    expect(data(await second.call("get_task", { taskId: "101" }))).toMatchObject({
      task: { castorPlan: { status: "proposed", text: "Nouveau plan" } },
    });

    expect(await confirm(mock, ALICE_SESSION_TOKEN, old.call)).toMatchObject({ status: 409, body: { error: { code: "PLAN_CHANGED" } } });
    const tampered = { ...fresh.call, body: { ...(fresh.call.body as object), planDigest: "0".repeat(16) } };
    expect(await confirm(mock, ALICE_SESSION_TOKEN, tampered)).toMatchObject({ status: 409, body: { error: { code: "PLAN_CHANGED" } } });
    expect(mock.state.cards.find((card) => card.id === "101")?.comments.some((c) => c.author.startsWith("Castor"))).toBe(false);

    expect((await confirm(mock, ALICE_SESSION_TOKEN, fresh.call)).status).toBe(200);
    expect(mock.state.cards.find((card) => card.id === "101")?.comments.at(-1)).toMatchObject({ text: "Nouveau plan" });
  });

  it("après validation : code au commit du plan, propose_code_plan refusé, PR proposée", async () => {
    const mock = new MockOrqea(standardData());
    const planner = bench({ mock, env: PLAN_FIRST });
    const proposal = await proposePlan(planner);
    const planCommit = planner.exec.deps.session.run?.baseCommit;
    data(await planner.call("finish", { taskId: "101", summary: "Plan.", status: "partial" }));
    expect((await confirm(mock, ALICE_SESSION_TOKEN, proposal.call)).status).toBe(200);

    // Le dépôt avance entre-temps : le code repart quand même du commit lu par le plan.
    const repo = mock.state.repos.find((candidate) => candidate.id === "r-shop")!;
    repo.commits.c0ffee9 = { ...repo.commits[repo.head]!, "src/orders.js": "// changé ailleurs\n" };
    repo.head = "c0ffee9";

    const coder = bench({ mock, env: PLAN_FIRST });
    data(await coder.call("apply_patch", { taskId: "101", path: "test/csv.test.js", diff: createFileDiff("test/csv.test.js", ["// test"]) }));
    expect(coder.exec.deps.session.run).toMatchObject({ mode: "code", planStatus: "validated", baseCommit: planCommit });
    expectError(await coder.call("propose_code_plan", { taskId: "101", plan: "Autre plan" }), "INVALID_ARGUMENT");
    data(await coder.call("finish", { taskId: "101", summary: "Fait selon le plan.", status: "complete" }));
    const pr = await coder.call("propose_pull_request", { taskId: "101", title: "Export CSV", body: "Selon le plan validé." });
    expect(pr.ok && pr.proposal?.kind).toBe("castor.open_pull_request");
  });
});

describe("V2 : cloisonnement des plans", () => {
  it("le plan de Bruno sur une carte partagée ne vaut pas pour Alice", async () => {
    const mock = new MockOrqea(standardData());
    const bruno = bench({ mock, token: BRUNO_POD_TOKEN, env: PLAN_FIRST });
    const proposal = await proposePlan(bruno, "105", "Plan de Bruno");
    expect((await confirm(mock, BRUNO_SESSION_TOKEN, proposal.call)).status).toBe(200);
    const brunoPlan = mock.state.plans[0]!;

    // Alice ne voit pas le plan de Bruno et repart en mode plan.
    const alice = bench({ mock, env: PLAN_FIRST });
    const task = data(await alice.call("get_task", { taskId: "105" }));
    expect(task).toMatchObject({ planFirst: PLAN_FIRST_GUIDANCE.none, task: { castorPlan: { status: "none" } } });
    // Le plan validé de Bruno est un commentaire de la carte (visible des membres), pas le plan d'Alice.
    expect((task.task as { castorPlan: unknown }).castorPlan).toEqual({ status: "none" });
    expectError(
      await alice.call("apply_patch", { taskId: "105", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }),
      "PLAN_NOT_VALIDATED",
    );

    // Même en forçant l'identifiant du plan de Bruno, Orqea refuse d'ouvrir un run de code pour Alice.
    const forced = await mock.transportFor(ALICE_POD_TOKEN).request({
      method: "POST",
      path: "/api/pod/castor/runs",
      body: { taskId: "105", mode: "code", planId: brunoPlan.planId },
    });
    expect(forced).toMatchObject({ status: 409, body: { error: { code: "PLAN_NOT_VALIDATED" } } });
  });

  it("une proposition de plan reste attachée à sa carte", async () => {
    const b = bench({ env: PLAN_FIRST });
    await proposePlan(b, "101");
    expectError(await b.call("propose_code_plan", { taskId: "103", plan: "Autre carte" }), "OTHER_TASK");
    expectError(await b.call("propose_code_plan", { taskId: "201", plan: "Carte de Bruno" }), "OTHER_TASK");
    const fresh = bench({ env: PLAN_FIRST });
    expectError(await fresh.call("propose_code_plan", { taskId: "201", plan: "Carte de Bruno" }), "not_found");
    expectError(await fresh.call("propose_code_plan", { taskId: "104", plan: "Carte chiffrée" }), "ENCRYPTED_BOARD");
  });
});

describe("V1 sans le plan d'abord", () => {
  it("le comportement V1 est inchangé : run de code direct, pas de marche à suivre", async () => {
    const b = bench();
    const task = data(await b.call("get_task", { taskId: "101" }));
    expect(task).not.toHaveProperty("planFirst");
    data(await b.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    expect(b.exec.deps.session.run).toMatchObject({ mode: "code", planStatus: "none" });
    expect(b.mock.state.requests.some((request) => request.path.endsWith("/plan"))).toBe(false);
  });
});
