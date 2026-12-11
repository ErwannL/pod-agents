/**
 * Contrat avec Orqea (`docs/agents/castor-contrat-orqea.md`) : le tableau des routes du document,
 * les appels réels du client (`orqea-api.ts`) et les routes servies par le faux Orqea doivent
 * correspondre exactement. Un écart fait échouer ce test.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CastorOrqeaApi, FRONT_ROUTES, type OrqeaRequest, type OrqeaTransport } from "../tools.js";
import { ALICE_POD_TOKEN, ALICE_SESSION_TOKEN, MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.js";
import { bench, CI1_FIX_DIFF, createFileDiff, data } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const doc = readFileSync(join(root, "docs", "agents", "castor-contrat-orqea.md"), "utf8");

interface DocRoute {
  id: string;
  method: string;
  path: string;
  query: string[];
  body: string[];
  scope: "pod" | "session";
}

function codes(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] as string).sort();
}

const ROUTES: DocRoute[] = doc
  .split("\n")
  .map((line) => /^\| ([RF]\d+) \| (GET|POST) \| `([^`]+)` \| ([^|]*) \| ([^|]*) \| (pod|session) \|/.exec(line))
  .filter((match): match is RegExpExecArray => match !== null)
  .map((match) => ({
    id: match[1] as string,
    method: match[2] as string,
    path: match[3] as string,
    query: codes(match[4] as string),
    body: codes(match[5] as string),
    scope: match[6] as "pod" | "session",
  }));

const SENTINELS: [string, string][] = [
  ["XTASKX", ":taskId"],
  ["XRUNX", ":runId"],
  ["XCIX", ":ciRunId"],
];

function normalize(path: string): string {
  return SENTINELS.reduce((value, [sentinel, name]) => value.split(sentinel).join(name), path);
}

/** Tous les appels du client, avec des identifiants sentinelles. */
async function clientCalls(): Promise<OrqeaRequest[]> {
  const calls: OrqeaRequest[] = [];
  const transport: OrqeaTransport = {
    async request(request) {
      calls.push(request);
      return { status: 500, body: null };
    },
  };
  const api = new CastorOrqeaApi(transport);
  await api.getTask("XTASKX");
  await api.openRun({ taskId: "XTASKX", mode: "code", planId: "plan" });
  await api.openRun({ taskId: "XTASKX", mode: "ci_fix", ciRunId: "XCIX" });
  await api.getRun("XRUNX");
  await api.listTree("XRUNX", { path: "", depth: 2 });
  await api.readFile("XRUNX", { path: "a", startLine: 1, endLine: 2 });
  await api.searchRepo("XRUNX", { query: "q", path: "", limit: 5 });
  await api.applyPatch("XRUNX", { path: "a", diff: "d" });
  await api.getDiff("XRUNX");
  await api.finishRun("XRUNX", { outcome: "succeeded", reason: "finished", summary: "s" });
  await api.savePlan("XRUNX", { plan: "p", questions: [] });
  await api.getCiRun("XTASKX", "XCIX");
  return calls;
}

describe("contrat avec Orqea", () => {
  it("le document décrit chaque route une seule fois", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(14);
    expect(new Set(ROUTES.map((route) => route.id)).size).toBe(ROUTES.length);
    expect(new Set(ROUTES.map((route) => `${route.method} ${route.path}`)).size).toBe(ROUTES.length);
  });

  it("les routes `pod` du document sont exactement celles qu'appelle le client, avec les mêmes paramètres", async () => {
    // Un même chemin peut être appelé avec plusieurs corps (R2 : code, plan, ci_fix) : on réunit leurs champs.
    const merged = new Map<string, { method: string; path: string; query: Set<string>; body: Set<string> }>();
    for (const call of await clientCalls()) {
      const path = normalize(call.path);
      const key = `${call.method} ${path}`;
      const entry = merged.get(key) ?? { method: call.method, path, query: new Set<string>(), body: new Set<string>() };
      for (const name of Object.keys(call.query ?? {})) entry.query.add(name);
      if (call.body !== null && typeof call.body === "object") for (const name of Object.keys(call.body)) entry.body.add(name);
      merged.set(key, entry);
    }
    const fromClient = [...merged.values()]
      .map(({ method, path, query, body }) => ({ method, path, query: [...query].sort(), body: [...body].sort() }))
      .sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
    const fromDoc = ROUTES.filter((route) => route.scope === "pod")
      .map(({ method, path, query, body }) => ({ method, path, query, body }))
      .sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
    expect(fromClient).toEqual(fromDoc);
  });

  it("les routes `session` du document sont celles des propositions, avec les mêmes corps", async () => {
    const frontPaths = [FRONT_ROUTES.createPullRequest("XRUNX"), FRONT_ROUTES.validatePlan("XRUNX"), FRONT_ROUTES.pushCiFix("XRUNX")]
      .map(normalize)
      .sort();
    const sessionRoutes = ROUTES.filter((route) => route.scope === "session");
    expect(sessionRoutes.map((route) => route.path).sort()).toEqual(frontPaths);
    for (const route of sessionRoutes) expect(route.method).toBe("POST");

    // Corps réels des propositions : PR (V1), plan (V2) et correction de CI (V3).
    const pr = bench();
    data(await pr.call("apply_patch", { taskId: "101", path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    data(await pr.call("finish", { taskId: "101", summary: "a", status: "complete" }));
    const proposedPr = await pr.call("propose_pull_request", { taskId: "101", title: "Ajoute a", body: "a" });
    const plan = bench({ env: { CASTOR_PLAN_FIRST: "on" } });
    const proposedPlan = await plan.call("propose_code_plan", { taskId: "101", plan: "Plan" });
    const fix = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    data(await fix.call("get_ci_run", { taskId: "101", ciRunId: "ci-1" }));
    data(await fix.call("apply_patch", { taskId: "101", path: "src/orders.js", diff: CI1_FIX_DIFF }));
    data(await fix.call("finish", { taskId: "101", summary: "Lint réparé.", status: "complete" }));
    const proposedFix = await fix.call("propose_ci_fix", { taskId: "101", commitMessage: "fix(lint): espaces en fin de ligne" });
    const proposals = [proposedPr, proposedPlan, proposedFix].map((result) => {
      if (!result.ok || !result.proposal) throw new Error(`proposition absente : ${JSON.stringify(result)}`);
      return result.proposal;
    });
    const bodies = new Map(
      proposals.map((proposal) => [normalize(proposal.call.path.replace(/run_\d+/, "XRUNX")), Object.keys(proposal.call.body).sort()]),
    );
    for (const route of sessionRoutes) expect(bodies.get(route.path), route.id).toEqual(route.body);
  });

  it("le faux Orqea sert chaque route du document avec un succès, et rien d'autre", async () => {
    const mock = new MockOrqea(standardData());
    const pod = new CastorOrqeaApi(mock.transportFor(ALICE_POD_TOKEN));
    const front = mock.transportFor(ALICE_SESSION_TOKEN);
    const statuses: number[] = [];
    const expectOk = <T extends { ok: boolean; status: number }>(result: T): T => {
      expect(result.ok, JSON.stringify(result)).toBe(true);
      statuses.push(result.status);
      return result;
    };

    expectOk(await pod.getTask("101"));
    const opened = expectOk(await pod.openRun({ taskId: "101", mode: "code" }));
    if (!opened.ok) throw new Error("run absent");
    const runId = opened.value.id;
    expectOk(await pod.getRun(runId));
    expectOk(await pod.listTree(runId, { path: "", depth: 2 }));
    expectOk(await pod.readFile(runId, { path: "src/orders.js", startLine: 1, endLine: 10 }));
    expectOk(await pod.searchRepo(runId, { query: "listOrders", path: "", limit: 5 }));
    expectOk(await pod.applyPatch(runId, { path: "src/a.js", diff: createFileDiff("src/a.js", ["a"]) }));
    const diff = expectOk(await pod.getDiff(runId));
    expectOk(await pod.finishRun(runId, { outcome: "succeeded", reason: "finished", summary: "s" }));
    expectOk(await pod.getCiRun("101", "ci-1"));
    const created = await front.request({
      method: "POST",
      path: FRONT_ROUTES.createPullRequest(runId),
      body: { title: "t", body: "b", diffDigest: diff.ok ? diff.value.digest : "" },
    });
    expect(created.status).toBe(201);

    const planRun = expectOk(await pod.openRun({ taskId: "103", mode: "plan" }));
    if (!planRun.ok) throw new Error("run de plan absent");
    const saved = expectOk(await pod.savePlan(planRun.value.id, { plan: "p", questions: [] }));
    if (!saved.ok) throw new Error("plan absent");
    const validated = await front.request({
      method: "POST",
      path: FRONT_ROUTES.validatePlan(planRun.value.id),
      body: { planId: saved.value.planId, planDigest: saved.value.digest },
    });
    expect(validated.status).toBe(200);

    const fixRun = expectOk(await pod.openRun({ taskId: "101", mode: "ci_fix", ciRunId: "ci-1" }));
    if (!fixRun.ok) throw new Error("run de réparation absent");
    expectOk(await pod.applyPatch(fixRun.value.id, { path: "src/orders.js", diff: CI1_FIX_DIFF }));
    const fixDiff = expectOk(await pod.getDiff(fixRun.value.id));
    expectOk(await pod.finishRun(fixRun.value.id, { outcome: "succeeded", reason: "finished", summary: "s" }));
    const pushed = await front.request({
      method: "POST",
      path: FRONT_ROUTES.pushCiFix(fixRun.value.id),
      body: { ciRunId: "ci-1", diffDigest: fixDiff.ok ? fixDiff.value.digest : "", commitMessage: "fix(lint): espaces" },
    });
    expect(pushed.status).toBe(201);

    const served = new Set(
      mock.state.requests.map((request) => {
        const path = request.path
          .replace(/\/runs\/run_\d+/, "/runs/:runId")
          .replace(/\/agent-runs\/run_\d+/, "/agent-runs/:runId")
          .replace(/\/tasks\/\d+$/, "/tasks/:taskId")
          .replace(/\/ci-runs\/[^/]+$/, "/ci-runs/:ciRunId");
        return `${request.method} ${path}`;
      }),
    );
    expect([...served].sort()).toEqual(ROUTES.map((route) => `${route.method} ${route.path}`).sort());
    for (const status of statuses) expect(status === 200 || status === 201).toBe(true);
  });

  it("chaque code d'erreur du faux Orqea et du client est documenté", () => {
    const server = readFileSync(join(root, "evals", "castor", "mock-orqea", "server.ts"), "utf8");
    const served = [...server.matchAll(/error\((\d{3}), "([A-Za-z_]+)"/g)].map((match) => `${match[1]} ${match[2]}`);
    expect(served.length).toBeGreaterThan(10);
    for (const code of new Set(served)) expect(doc, code).toContain(code);

    const common = readFileSync(join(root, "packages", "tools", "src", "castor", "tools", "common.ts"), "utf8");
    const handled = [...common.matchAll(/case "([A-Z_]+)":/g)].map((match) => match[1] as string).filter((code) => !code.startsWith("HTTP_"));
    for (const code of handled) expect(doc, code).toContain(code);
  });

  it("aucune route ne prend d'identifiant d'utilisateur, de propriétaire ou de jeton", () => {
    for (const route of ROUTES) {
      for (const name of [...route.query, ...route.body, route.path]) {
        expect(name, route.id).not.toMatch(/user|owner|token|secret|github/i);
      }
    }
  });
});
