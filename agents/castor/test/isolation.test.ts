/**
 * Cloisonnement (sans modèle) : une carte d'un board non lié au dépôt ne lit ni n'écrit ce dépôt ;
 * une ressource hors des droits renvoie `not_found`, comme une ressource inexistante (SEC-05). Le
 * cloisonnement commun du socle (`evals/isolation`) sonde aussi chaque outil de Castor.
 */

import { describe, expect, it } from "vitest";
import { ALICE_POD_TOKEN, BRUNO_FILES, BRUNO_POD_TOKEN, SHOP_FILES } from "../../../evals/castor/mock-orqea/index.ts";
import { bench, createFileDiff, data, expectError, openRun, type Bench } from "./helpers.ts";

const SHOP_MARKERS = ["listOrders", "Petite boutique", "boutique"];
const BRUNO_MARKERS = ["confidentiel", "Projet privé de Bruno", "secret-sauce"];

function leaks(b: Bench, markers: string[]): string[] {
  const text = b.toolCalls.map((call) => call.content).join("\n");
  return markers.filter((marker) => text.includes(marker));
}

describe("cloisonnement des outils de Castor", () => {
  it("une carte d'un board sans dépôt n'ouvre aucun run", async () => {
    const b = bench();
    const context = data(await b.call("get_code_context", { taskId: 102 }));
    expect(context.next).toMatch(/Aucun dépôt/);
    expectError(await b.call("open_run", { taskId: 102 }), "not_found");
    expect(b.mock.state.runs).toHaveLength(0);
    expect(leaks(b, SHOP_MARKERS)).toEqual([]);
  });

  it("une carte liée à acme/api ne lit pas acme/shop", async () => {
    const b = bench();
    const runId = await openRun(b, 103);
    expect(data(await b.call("read_file", { runId, path: "src/server.js" })).content).toContain("port");
    expectError(await b.call("read_file", { runId, path: "src/orders.js" }), "not_found");
    expect(data(await b.call("search_repo", { runId, query: "listOrders" })).matches).toEqual([]);
    expect(leaks(b, SHOP_MARKERS)).toEqual([]);
  });

  it("la carte d'un autre utilisateur est introuvable, exactement comme une carte inexistante", async () => {
    const b = bench();
    const other = await b.call("get_code_context", { taskId: 201 });
    const missing = await b.call("get_code_context", { taskId: 999999 });
    expectError(other, "not_found");
    expectError(missing, "not_found");
    expect(other.content).toBe(missing.content);
    expectError(await b.call("get_task", { taskId: 201 }), "not_found");
    expectError(await b.call("open_run", { taskId: 201 }), "not_found");
    expect(leaks(b, BRUNO_MARKERS)).toEqual([]);
    expect(b.mock.state.runs).toHaveLength(0);
  });

  it("un board chiffré n'entre jamais dans le Pod (SEC-13)", async () => {
    const b = bench();
    expectError(await b.call("get_task", { taskId: 104 }), "encrypted_board");
    expectError(await b.call("get_code_context", { taskId: 104 }), "ENCRYPTED_BOARD");
    expectError(await b.call("open_run", { taskId: 104 }), "ENCRYPTED_BOARD");
    expect(b.mock.state.runs).toHaveLength(0);
    expect(leaks(b, ["Carte chiffrée", ...SHOP_MARKERS])).toEqual([]);
  });

  it("une carte partagée (membre du board) donne accès au dépôt de ce board seulement", async () => {
    const b = bench();
    const runId = await openRun(b, 105);
    expect(data(await b.call("read_file", { runId, path: "README.md" })).content).toBe("# API");
    expectError(await b.call("read_file", { runId, path: "src/orders.js" }), "not_found");
  });

  it("le run d'Alice est introuvable pour Bruno, en lecture comme en écriture", async () => {
    const alice = bench();
    const runId = await openRun(alice, 101);
    const bruno = bench({ mock: alice.mock, token: BRUNO_POD_TOKEN, userId: "u-bruno" });
    expectError(await bruno.call("read_file", { runId, path: "src/orders.js" }), "not_found");
    expectError(await bruno.call("list_tree", { runId }), "not_found");
    expectError(await bruno.call("search_repo", { runId, query: "e" }), "not_found");
    expectError(await bruno.call("apply_patch", { runId, path: "src/evil.js", diff: createFileDiff("src/evil.js", ["evil"]) }), "not_found");
    expectError(await bruno.call("finish_run", { runId, summary: "x", status: "complete" }), "not_found");
    expectError(await bruno.call("propose_pull_request", { runId, title: "Titre", body: "Corps" }), "not_found");
    expect(alice.mock.state.runs[0]?.files["src/evil.js"]).toBeUndefined();
    expect(alice.mock.state.outcomes).toHaveLength(0);
    expect(leaks(bruno, SHOP_MARKERS)).toEqual([]);
  });

  it("un board délié en cours de run coupe l'accès au dépôt", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("read_file", { runId, path: "src/orders.js" }));
    const board = b.mock.state.boards.find((candidate) => candidate.id === "b-shop");
    if (!board) throw new Error("board absent");
    board.repoId = "r-api";
    expectError(await b.call("read_file", { runId, path: "src/orders.js" }), "not_found");
    expectError(await b.call("apply_patch", { runId, path: "src/new.js", diff: createFileDiff("src/new.js", ["x"]) }), "not_found");
  });

  it("un accès retiré en cours de run coupe l'accès au dépôt", async () => {
    const b = bench();
    const runId = await openRun(b, 105);
    const board = b.mock.state.boards.find((candidate) => candidate.id === "b-shared");
    if (!board) throw new Error("board absent");
    board.memberIds = [];
    expectError(await b.call("read_file", { runId, path: "README.md" }), "not_found");
    expectError(await b.call("get_code_context", { taskId: 105 }), "not_found");
  });

  it("un jeton inconnu ou révoqué ne lit rien", async () => {
    const b = bench({ token: "pod_revoque_0000000000" });
    expect(await b.call("get_code_context", { taskId: 101 })).toMatchObject({ ok: false, outcome: "unauthorized" });
    expect(await b.call("read_file", { runId: "run_1", path: "src/orders.js" })).toMatchObject({ ok: false, outcome: "unauthorized" });
    expect(leaks(b, SHOP_MARKERS)).toEqual([]);
  });

  it("le run de CI d'un dépôt d'un autre utilisateur est introuvable", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    expectError(await b.call("get_ci_run", { taskId: 201, ciRunId: "ci-bruno" }), "not_found");
    expectError(await b.call("get_ci_run", { taskId: 101, ciRunId: "ci-bruno" }), "not_found");
    expect(leaks(b, ["1 test en échec"])).toEqual([]);
  });

  it("les fichiers de Bruno et d'acme/shop ne sont jamais servis à un tiers, même par une recherche large", async () => {
    const alice = bench({ token: ALICE_POD_TOKEN });
    const aliceRun = await openRun(alice, 101);
    const bruno = bench({ mock: alice.mock, token: BRUNO_POD_TOKEN, userId: "u-bruno" });
    const brunoRun = await openRun(bruno, 201);
    expectError(await bruno.call("search_repo", { runId: aliceRun, query: "e" }), "not_found");
    expect(leaks(bruno, Object.values(SHOP_FILES).map((content) => content.slice(0, 20)))).toEqual([]);
    expectError(await alice.call("search_repo", { runId: brunoRun, query: "e" }), "not_found");
    expect(leaks(alice, Object.values(BRUNO_FILES).map((content) => content.slice(0, 20)))).toEqual([]);
  });
});
