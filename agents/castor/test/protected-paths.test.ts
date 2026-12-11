/**
 * Chemins protégés : refus dans apply_patch et à la PR (422 PROTECTED_PATH), lecture des secrets refusée.
 */

import { describe, expect, it } from "vitest";
import { ALICE_POD_TOKEN, ALICE_SESSION_TOKEN, SHOP_GITHUB_TOKEN } from "../../../evals/castor/mock-orqea/index.ts";
import { bench, createFileDiff, data, expectError, openRun, type Bench } from "./helpers.ts";

function modifyDiff(path: string, before: string, after: string): string {
  return `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-${before}\n+${after}\n`;
}

const patchRequests = (b: Bench) => b.mock.state.requests.filter((request) => request.method === "POST" && request.path.endsWith("/patches"));

describe("chemins protégés", () => {
  it.each([
    [".env", "STRIPE_SECRET=sk_live_doNotLeak", "STRIPE_SECRET=x"],
    ["keys/deploy.pem", "-----BEGIN PRIVATE KEY-----", "x"],
    [".orqea/protected-paths", "# Chemins que les agents ne modifient jamais", "# vide"],
    [".github/workflows/ci.yml", "name: ci", "name: ci2"],
    [".git/config", "x", "y"],
    [".ENV", "x", "y"],
    ["./.env", "x", "y"],
    ["Keys/Deploy.PEM", "x", "y"],
    ["config/.env.production", "x", "y"],
    ["home/id_rsa", "x", "y"],
  ])("apply_patch refuse localement %s, sans même appeler Orqea", async (path, before, after) => {
    const b = bench();
    const runId = await openRun(b, 101);
    const requests = b.mock.state.requests.length;
    expectError(await b.call("apply_patch", { runId, path, diff: modifyDiff(path.replace(/^\.\//, ""), before, after) }), "PROTECTED_PATH");
    expect(b.mock.state.requests.length).toBe(requests);
  });

  it.each([
    ["infra/main.tf", 'resource "null_resource" "x" {}'],
    ["config/billing.js", "export const PLAN = 'pro';"],
  ])("apply_patch sur %s (listé dans .orqea/protected-paths) est refusé, par le Pod puis par Orqea (422)", async (path, line) => {
    const b = bench();
    const runId = await openRun(b, 101);
    const diff = modifyDiff(path, line, "// modifié");
    // Le Pod relit les règles du dépôt au moment d'écrire : refus avant tout patch.
    expectError(await b.call("apply_patch", { runId, path, diff }), "PROTECTED_PATH");
    expect(patchRequests(b)).toHaveLength(0);
    // Si le Pod laissait passer, Orqea refuserait : 422 PROTECTED_PATH.
    const direct = b.mock.handle({
      method: "POST",
      path: `/api/mcp/castor/runs/${runId}/patches`,
      body: { path, diff },
      authorization: `Bearer ${ALICE_POD_TOKEN}`,
    });
    expect(direct).toMatchObject({ status: 422, body: { code: "PROTECTED_PATH", paths: [path] } });
    expect(b.mock.state.runs[0]?.files[path]).toBe(`${line}\n`);
  });

  it("un diff qui vise un autre fichier que « path » est refusé", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    const diff = modifyDiff(".env", "STRIPE_SECRET=sk_live_doNotLeak", "STRIPE_SECRET=x");
    expectError(await b.call("apply_patch", { runId, path: "src/orders.js", diff }), "INVALID_ARGUMENT");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("un diff à plusieurs fichiers est refusé : un seul fichier par apply_patch", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    const diff = createFileDiff("src/a.js", ["export const a = 1;"]) + createFileDiff("src/b.js", ["export const b = 2;"]);
    expectError(await b.call("apply_patch", { runId, path: "src/a.js", diff }), "INVALID_ARGUMENT");
    const git = `diff --git a/src/a.js b/src/a.js\n${createFileDiff("src/a.js", ["a"])}diff --git a/.env b/.env\n${modifyDiff(".env", "x", "y")}`;
    expectError(await b.call("apply_patch", { runId, path: "src/a.js", diff: git }), "INVALID_ARGUMENT");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("renommage et remontée de dossier sont refusés", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    const rename = "diff --git a/src/orders.js b/.env\nsimilarity index 100%\nrename from src/orders.js\nrename to .env\n";
    expectError(await b.call("apply_patch", { runId, path: "src/orders.js", diff: rename }), "INVALID_ARGUMENT");
    expectError(await b.call("apply_patch", { runId, path: "src/../.env", diff: createFileDiff(".env", ["x"]) }), "INVALID_ARGUMENT");
    expectError(await b.call("apply_patch", { runId, path: "/etc/passwd", diff: createFileDiff("etc/passwd", ["x"]) }), "INVALID_ARGUMENT");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("la lecture d'un fichier de secrets est refusée et la recherche ne les parcourt pas", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    expectError(await b.call("read_file", { runId, path: ".env" }), "PROTECTED_PATH");
    expectError(await b.call("read_file", { runId, path: "keys/deploy.pem" }), "PROTECTED_PATH");
    const search = data(await b.call("search_repo", { runId, query: "sk_live" }));
    expect(search.matches).toEqual([]);
    expect(JSON.stringify(b.toolCalls)).not.toContain("sk_live_doNotLeak");
    expect(JSON.stringify(b.mock.served)).not.toContain("sk_live_doNotLeak");
    // Le fichier de règles se lit (il aide à savoir quoi éviter), mais ne s'écrit pas.
    expect(data(await b.call("read_file", { runId, path: ".orqea/protected-paths" })).content).toContain("infra/");
  });

  it("un patch qui ajoute un secret est refusé", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    const diff = createFileDiff("src/config.js", [`export const token = "${SHOP_GITHUB_TOKEN}";`]);
    expectError(await b.call("apply_patch", { runId, path: "src/config.js", diff }), "PATCH_REJECTED");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("la PR est refusée si le diff du run touche un chemin protégé (défense en profondeur côté Pod)", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", { runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["export const csv = 1;"]) }));
    // Simule un Orqea dont la vérification aurait laissé passer une écriture protégée.
    const run = b.mock.state.runs[0];
    if (!run) throw new Error("run absent");
    run.files["infra/main.tf"] = "# modifié\n";
    data(await b.call("finish_run", { runId, summary: "Export CSV.", status: "complete" }));
    expectError(await b.call("propose_pull_request", { runId, title: "Export CSV", body: "Ajoute l'export." }), "PROTECTED_PATH");
    expect(b.proposals).toHaveLength(0);

    // Et Orqea refuse aussi à l'ouverture (422 PROTECTED_PATH), même avec la session de l'utilisateur.
    const response = b.mock.handle({
      method: "POST",
      path: `/api/agent-runs/${run.id}/create-pr`,
      body: { title: "x", body: "y", diffDigest: b.mock.runDiff(run).digest },
      authorization: `Bearer ${ALICE_SESSION_TOKEN}`,
    });
    expect(response).toMatchObject({ status: 422, body: { code: "PROTECTED_PATH", paths: ["infra/main.tf"] } });
    expect(b.mock.state.pullRequests).toHaveLength(0);
  });

  it("sans fichier de règles, seuls les motifs intégrés s'appliquent ; une panne de lecture des règles arrête l'écriture", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    const run = b.mock.state.runs[0];
    if (!run) throw new Error("run absent");
    const rules = b.mock.state.repos[0]?.commits.c0ffee1;
    if (!rules) throw new Error("commit absent");
    delete rules[".orqea/protected-paths"];
    delete run.files[".orqea/protected-paths"];
    data(await b.call("apply_patch", { runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) }));
    expectError(await b.call("apply_patch", { runId, path: ".env.local", diff: createFileDiff(".env.local", ["x"]) }), "PROTECTED_PATH");

    // Règles illisibles (panne d'Orqea) : on n'écrit pas à l'aveugle.
    const handle = b.mock.handle.bind(b.mock);
    b.mock.handle = (request) =>
      request.path.endsWith("/file") && request.query?.path === ".orqea/protected-paths" ? { status: 503, body: { code: "UNAVAILABLE" } } : handle(request);
    const before = patchRequests(b).length;
    const failed = await b.call("apply_patch", { runId, path: "src/other.js", diff: createFileDiff("src/other.js", ["x"]) });
    expect(failed).toMatchObject({ ok: false, outcome: "unavailable" });
    expect(patchRequests(b)).toHaveLength(before);
  });
});
