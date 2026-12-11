/**
 * Contrat avec Orqea (`docs/agents/castor-contrat-orqea.md`) : le tableau des routes du document, le
 * catalogue du socle (`ORQEA_ROUTES`, clés `castor*`), les appels réels des outils et les routes
 * servies par le faux Orqea doivent correspondre exactement. Un écart fait échouer ce test.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ORQEA_ROUTES, type OrqeaRoute } from "@pod/core";
import type { Delegation } from "@pod/core";
import { castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { ALICE_CI_DELEGATION_TOKEN, ALICE_SESSION_TOKEN, MockOrqea, standardData } from "../../../evals/castor/mock-orqea/index.ts";
import { CI1_FIX_DIFF, bench, confirm, createFileDiff, data, openRun } from "./helpers.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const doc = readFileSync(join(root, "docs", "agents", "castor-contrat-orqea.md"), "utf8");

interface DocRoute {
  id: string;
  method: string;
  path: string;
  query: string[];
  body: string[];
  scope: string;
  key: string | null;
}

function codes(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] as string).sort();
}

const ROUTES: DocRoute[] = doc
  .split("\n")
  .map((line) => /^\| ([RF]\d+) \| (GET|POST) \| `([^`]+)` \| ([^|]*) \| ([^|]*) \| ([^|]+) \| ([^|]*) \|/.exec(line))
  .filter((match): match is RegExpExecArray => match !== null)
  .map((match) => ({
    id: match[1] as string,
    method: match[2] as string,
    path: match[3] as string,
    query: codes(match[4] as string),
    body: codes(match[5] as string),
    scope: (match[6] as string).trim(),
    key: codes(match[7] as string)[0] ?? null,
  }));

const CATALOG = ORQEA_ROUTES as Readonly<Record<string, OrqeaRoute>>;
const CASTOR_KEYS = Object.keys(CATALOG).filter((key) => key.startsWith("castor"));

/** Chemin d'une requête ramené à la forme du document (`:taskId`, `:runId`, `:ciRunId`). */
function templateOf(path: string): string {
  return path
    .replace(/^\/api\/mcp\/tasks\/[^/]+$/, "/api/mcp/tasks/:taskId")
    .replace(/^\/api\/mcp\/castor\/tasks\/[^/]+\/context$/, "/api/mcp/castor/tasks/:taskId/context")
    .replace(/^\/api\/mcp\/castor\/runs\/[^/]+/, "/api/mcp/castor/runs/:runId")
    .replace(/^\/api\/mcp\/castor\/ci-runs\/[^/]+$/, "/api/mcp/castor/ci-runs/:ciRunId")
    .replace(/^\/api\/agent-runs\/[^/]+\//, "/api/agent-runs/:runId/");
}

interface Recorded {
  method: string;
  path: string;
  query: string[];
  body: string[];
}

/** Faux Orqea dont chaque appel du client du socle est enregistré (méthode, chemin, noms des paramètres). */
function recordingMock(): { mock: MockOrqea; calls: Recorded[] } {
  const mock = new MockOrqea(standardData());
  const calls: Recorded[] = [];
  const inner = mock.fetch;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ method: init?.method ?? "GET", path: templateOf(url.pathname), query: [...url.searchParams.keys()].sort(), body: Object.keys(body).sort() });
    return inner(input, init);
  };
  Object.defineProperty(mock, "fetch", { value: fetch });
  return { mock, calls };
}

const DELEGATION: Delegation = {
  id: "d-alice-ci",
  agentId: "castor",
  boardIds: ["b-shop"],
  tools: castor.castorToolNames({ planFirst: true, ciRepair: true }),
  writesWithoutConfirmation: ["push_ci_fix"],
  repo: "acme/shop",
  branchPattern: "agent/*",
};

/** Parcours complet (V1, V2, V3, poussée déléguée) par les outils : toutes les routes du contrat. */
async function fullTour() {
  const { mock, calls } = recordingMock();
  const env = { CASTOR_PLAN_FIRST: "on", CASTOR_CI_REPAIR: "on" };
  const b = bench({ mock, env });

  // V2 puis V1 : plan proposé, validé par le front, puis code et PR.
  data(await b.call("get_task", { taskId: 101 }));
  data(await b.call("get_code_context", { taskId: 101 }));
  const planRun = await openRun(b, 101);
  const plan = await b.call("propose_code_plan", { runId: planRun, plan: "1. Ajouter l'export.", questions: ["Virgule ?"] });
  data(await b.call("finish_run", { runId: planRun, summary: "Plan.", status: "complete" }));
  if (!plan.proposal) throw new Error("plan absent");
  expect((await confirm(b, ALICE_SESSION_TOKEN, plan.proposal)).status).toBe(200);
  const codeRun = await openRun(b, 101);
  data(await b.call("list_tree", { runId: codeRun }));
  data(await b.call("read_file", { runId: codeRun, path: "src/orders.js", startLine: 1, endLine: 10 }));
  data(await b.call("search_repo", { runId: codeRun, query: "listOrders", path: "src" }));
  data(await b.call("apply_patch", { runId: codeRun, path: "src/a.js", diff: createFileDiff("src/a.js", ["export const a = 1;"]) }));
  data(await b.call("finish_run", { runId: codeRun, summary: "Fait.", status: "complete" }));
  const pr = await b.call("propose_pull_request", { runId: codeRun, title: "Ajoute a", body: "Ajoute a." });
  if (!pr.proposal) throw new Error("PR absente");
  expect((await confirm(b, ALICE_SESSION_TOKEN, pr.proposal)).status).toBe(201);

  // V3 confirmée : correction proposée, poussée par le front.
  data(await b.call("get_ci_run", { taskId: 101, ciRunId: "ci-1" }));
  const fixRun = await openRun(b, 101, "ci-1");
  data(await b.call("apply_patch", { runId: fixRun, path: "src/orders.js", diff: CI1_FIX_DIFF }));
  data(await b.call("finish_run", { runId: fixRun, summary: "Lint.", status: "complete" }));
  const fix = await b.call("propose_ci_fix", { runId: fixRun, commitMessage: "fix(lint): espaces en fin de ligne" });
  if (!fix.proposal) throw new Error("correction absente");

  // V3 déléguée : la même correction, poussée par l'outil délégué.
  const delegated = bench({ mock, env, token: ALICE_CI_DELEGATION_TOKEN, trigger: "event", delegation: DELEGATION });
  data(await delegated.call("push_ci_fix", { runId: fixRun, commitMessage: "fix(lint): espaces en fin de ligne" }));

  return { mock, calls, proposals: [pr.proposal, plan.proposal, fix.proposal] };
}

describe("contrat avec Orqea", () => {
  it("le document décrit chaque route une seule fois", () => {
    expect(ROUTES.length).toBe(15);
    expect(new Set(ROUTES.map((route) => route.id)).size).toBe(ROUTES.length);
    expect(new Set(ROUTES.map((route) => `${route.method} ${route.path}`)).size).toBe(ROUTES.length);
  });

  it("chaque clé `castor*` du catalogue du socle est au document, avec la même méthode, le même chemin et les mêmes paramètres", () => {
    const documented = ROUTES.filter((route) => route.key?.startsWith("castor")).map((route) => route.key);
    expect([...documented].sort()).toEqual([...CASTOR_KEYS].sort());
    for (const route of ROUTES.filter((candidate) => candidate.key !== null)) {
      const entry = CATALOG[route.key as string];
      if (!entry) throw new Error(`${route.id} : clé ${String(route.key)} absente du catalogue`);
      expect({ method: entry.method, path: entry.path, query: [...entry.query].sort() }, route.id).toEqual({
        method: route.method,
        path: route.path,
        query: route.query,
      });
    }
  });

  it("drapeaux du catalogue : lectures `tool`, copie de travail `workspaceWrite`, F3 seule `delegatedWrite`", () => {
    for (const key of CASTOR_KEYS) {
      const entry = CATALOG[key] as OrqeaRoute;
      if (entry.method === "GET") expect({ key, tool: entry.tool, workspace: entry.workspaceWrite, delegated: entry.delegatedWrite }).toEqual({ key, tool: true, workspace: undefined, delegated: undefined });
      else if (key === "castorPushCiFix") expect({ tool: entry.tool, workspace: entry.workspaceWrite, delegated: entry.delegatedWrite }).toEqual({ tool: false, workspace: undefined, delegated: true });
      else expect({ key, tool: entry.tool, workspace: entry.workspaceWrite, delegated: entry.delegatedWrite }).toEqual({ key, tool: false, workspace: true, delegated: undefined });
    }
    // F1 et F2 ne sont jamais appelées par le Pod : elles ne sont pas au catalogue.
    for (const route of ROUTES.filter((candidate) => candidate.id === "F1" || candidate.id === "F2")) {
      expect(route.key).toBeNull();
      expect(Object.values(CATALOG).some((entry) => entry.path === route.path)).toBe(false);
    }
  });

  it("les appels réels des outils suivent le document (paramètres de requête et champs du corps)", async () => {
    const { calls } = await fullTour();
    const merged = new Map<string, { query: Set<string>; body: Set<string> }>();
    for (const call of calls) {
      const key = `${call.method} ${call.path}`;
      const entry = merged.get(key) ?? { query: new Set<string>(), body: new Set<string>() };
      for (const name of call.query) entry.query.add(name);
      for (const name of call.body) entry.body.add(name);
      merged.set(key, entry);
    }
    const pod = ROUTES.filter((route) => route.key !== null);
    expect([...merged.keys()].sort()).toEqual(pod.map((route) => `${route.method} ${route.path}`).sort());
    for (const route of pod) {
      const seen = merged.get(`${route.method} ${route.path}`);
      // Les paramètres facultatifs (R2 : planId, ciRunId) sont réunis sur tout le parcours.
      expect({ id: route.id, query: [...(seen?.query ?? [])].sort(), body: [...(seen?.body ?? [])].sort() }).toEqual({
        id: route.id,
        query: route.query,
        body: route.body,
      });
    }
  });

  it("les routes `session` du document sont celles des propositions, avec les mêmes corps", async () => {
    const { proposals } = await fullTour();
    const bodies = new Map(proposals.map((proposal) => [templateOf(proposal.call.path), Object.keys(proposal.call.body ?? {}).sort()]));
    const session = ROUTES.filter((route) => route.scope.startsWith("session"));
    expect(session.map((route) => route.id)).toEqual(["F1", "F2", "F3"]);
    expect([...bodies.keys()].sort()).toEqual(session.map((route) => route.path).sort());
    for (const route of session) {
      expect(route.method).toBe("POST");
      expect(bodies.get(route.path), route.id).toEqual(route.body);
    }
    const operations = [castor.OPEN_PULL_REQUEST, castor.VALIDATE_PLAN, castor.PUSH_CI_FIX];
    expect(operations.map((operation) => operation.path).sort()).toEqual(session.map((route) => route.path).sort());
  });

  it("le faux Orqea sert chaque route du document, et rien d'autre", async () => {
    const { mock } = await fullTour();
    const served = new Set(mock.state.requests.map((request) => `${request.method} ${templateOf(request.path)}`));
    expect([...served].sort()).toEqual(ROUTES.map((route) => `${route.method} ${route.path}`).sort());
    expect(mock.state.pullRequests).toHaveLength(1);
    expect(mock.state.pushes).toEqual([expect.objectContaining({ via: "delegation" })]);
  });

  it("chaque code d'erreur du faux Orqea et chaque code traduit par Castor est documenté", () => {
    const server = readFileSync(join(root, "evals", "castor", "mock-orqea", "server.ts"), "utf8");
    const served = [...server.matchAll(/error\((\d{3}), "([A-Za-z_]+)"/g)]
      .map((match) => `${match[1]} ${match[2]}`)
      .filter((code) => !code.startsWith("404"));
    expect(served.length).toBeGreaterThan(10);
    for (const code of new Set(served)) expect(doc, code).toContain(code);

    const errors = readFileSync(join(root, "packages", "tools", "src", "castor", "errors.ts"), "utf8");
    const translated = /const ORQEA_CODES[\s\S]*?\n\};/.exec(errors)?.[0] ?? "";
    const orqeaCodes = [...translated.matchAll(/^ {2}([A-Z_]+): \{ code: "([A-Z_]+)"/gm)];
    expect(orqeaCodes.length).toBeGreaterThan(10);
    for (const [, from, to] of orqeaCodes) {
      expect(doc, from).toContain(`\`${from as string}\``);
      expect(doc, to).toContain(`\`${to as string}\``);
    }
  });

  it("aucune route ne prend d'identifiant d'utilisateur, de propriétaire ou de jeton", () => {
    for (const route of ROUTES) {
      for (const name of [...route.query, ...route.body, route.path]) {
        expect(name, route.id).not.toMatch(/user|owner|token|secret|github/i);
      }
    }
  });
});
