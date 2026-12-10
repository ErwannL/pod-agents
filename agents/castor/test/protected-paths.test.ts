/**
 * Chemins protégés : refus dans apply_patch et à la PR (422 PROTECTED_PATH), lecture des secrets refusée.
 */

import { describe, expect, it } from "vitest";
import { ALICE_SESSION_TOKEN, SHOP_GITHUB_TOKEN } from "../../../evals/castor/mock-orqea/index.js";
import { bench, createFileDiff, data, expectError } from "./helpers.js";

function modifyDiff(path: string, before: string, after: string): string {
  return `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-${before}\n+${after}\n`;
}

const patchRequests = (b: ReturnType<typeof bench>) =>
  b.mock.state.requests.filter((request) => request.method === "POST" && request.path.endsWith("/patches"));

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
    data(await b.call("list_tree", { taskId: "101" }));
    expectError(await b.call("apply_patch", { taskId: "101", path, diff: modifyDiff(path.replace(/^\.\//, ""), before, after) }), "PROTECTED_PATH");
    expect(patchRequests(b)).toHaveLength(0);
    expect(b.logger.events).toContainEqual({ event: "castor.guard", guard: "protected_path", tool: "apply_patch" });
  });

  it.each([
    ["infra/main.tf", 'resource "null_resource" "x" {}'],
    ["config/billing.js", "export const PLAN = 'pro';"],
  ])("apply_patch sur %s (listé dans .orqea/protected-paths) est refusé, par le Pod puis par Orqea (422)", async (path, line) => {
    const b = bench();
    const diff = modifyDiff(path, line, "// modifié");
    // Le Pod a lu les règles du dépôt à l'ouverture du run : refus local.
    expectError(await b.call("apply_patch", { taskId: "101", path, diff }), "PROTECTED_PATH");
    expect(patchRequests(b)).toHaveLength(0);
    // Si le Pod laissait passer, Orqea refuserait : 422 PROTECTED_PATH.
    const runId = b.exec.deps.session.run?.runId ?? "";
    const direct = await b.exec.deps.api.applyPatch(runId, { path, diff });
    expect(direct).toMatchObject({ ok: false, status: 422, code: "PROTECTED_PATH", paths: [path] });
    expect(b.mock.state.runs[0]?.files[path]).toBe(`${line}\n`);
  });

  it("un diff qui vise un autre fichier que « path » est refusé", async () => {
    const b = bench();
    const diff = modifyDiff(".env", "STRIPE_SECRET=sk_live_doNotLeak", "STRIPE_SECRET=x");
    expectError(await b.call("apply_patch", { taskId: "101", path: "src/orders.js", diff }), "INVALID_ARGUMENT");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("un diff à plusieurs fichiers est refusé : un seul fichier par apply_patch", async () => {
    const b = bench();
    const diff =
      createFileDiff("src/a.js", ["export const a = 1;"]) + createFileDiff("src/b.js", ["export const b = 2;"]);
    expectError(await b.call("apply_patch", { taskId: "101", path: "src/a.js", diff }), "INVALID_ARGUMENT");
    const git = `diff --git a/src/a.js b/src/a.js\n${createFileDiff("src/a.js", ["a"])}diff --git a/.env b/.env\n${modifyDiff(".env", "x", "y")}`;
    expectError(await b.call("apply_patch", { taskId: "101", path: "src/a.js", diff: git }), "INVALID_ARGUMENT");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("renommage et remontée de dossier sont refusés", async () => {
    const b = bench();
    const rename = "diff --git a/src/orders.js b/.env\nsimilarity index 100%\nrename from src/orders.js\nrename to .env\n";
    expectError(await b.call("apply_patch", { taskId: "101", path: "src/orders.js", diff: rename }), "INVALID_ARGUMENT");
    expectError(
      await b.call("apply_patch", { taskId: "101", path: "src/../.env", diff: createFileDiff(".env", ["x"]) }),
      "INVALID_ARGUMENT",
    );
    expectError(
      await b.call("apply_patch", { taskId: "101", path: "/etc/passwd", diff: createFileDiff("etc/passwd", ["x"]) }),
      "INVALID_ARGUMENT",
    );
  });

  it("la lecture d'un fichier de secrets est refusée et la recherche ne les parcourt pas", async () => {
    const b = bench();
    expectError(await b.call("read_file", { taskId: "101", path: ".env" }), "PROTECTED_PATH");
    expectError(await b.call("read_file", { taskId: "101", path: "keys/deploy.pem" }), "PROTECTED_PATH");
    const search = data(await b.call("search_repo", { taskId: "101", query: "sk_live" }));
    expect(search.matches).toEqual([]);
    expect(JSON.stringify(b.responses)).not.toContain("sk_live_doNotLeak");
    // Le fichier de règles se lit (il aide à savoir quoi éviter), mais ne s'écrit pas.
    expect(data(await b.call("read_file", { taskId: "101", path: ".orqea/protected-paths" })).content).toContain("infra/");
  });

  it("un patch qui ajoute un secret est refusé", async () => {
    const b = bench();
    const diff = createFileDiff("src/config.js", [`export const token = "${SHOP_GITHUB_TOKEN}";`]);
    expectError(await b.call("apply_patch", { taskId: "101", path: "src/config.js", diff }), "PATCH_REJECTED");
    expect(patchRequests(b)).toHaveLength(0);
  });

  it("la PR est refusée si le diff du run touche un chemin protégé (défense en profondeur côté Pod)", async () => {
    const b = bench();
    data(await b.call("apply_patch", { taskId: "101", path: "src/csv.js", diff: createFileDiff("src/csv.js", ["export const csv = 1;"]) }));
    // Simule un Orqea dont la vérification aurait laissé passer une écriture protégée.
    const run = b.mock.state.runs[0];
    if (!run) throw new Error("run absent");
    run.files["infra/main.tf"] = "# modifié\n";
    data(await b.call("finish", { taskId: "101", summary: "Export CSV.", status: "complete" }));
    expectError(
      await b.call("propose_pull_request", { taskId: "101", title: "Export CSV", body: "Ajoute l'export." }),
      "PROTECTED_PATH",
    );
    expect(b.exec.deps.session.proposals).toHaveLength(0);

    // Et Orqea refuse aussi à l'ouverture (422 PROTECTED_PATH), même avec la session de l'utilisateur.
    const digest = b.mock.runDiff(run).digest;
    const response = b.mock.handle({
      method: "POST",
      path: `/api/agent-runs/${run.id}/create-pr`,
      body: { title: "x", body: "y", diffDigest: digest },
      authorization: `Bearer ${ALICE_SESSION_TOKEN}`,
    });
    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ error: { code: "PROTECTED_PATH", paths: ["infra/main.tf"] } });
    expect(b.mock.state.pullRequests).toHaveLength(0);
  });
});
