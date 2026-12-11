/**
 * Cloisonnement (sans modèle) : une carte d'un board non lié au dépôt ne lit ni n'écrit ce dépôt ;
 * une ressource hors des droits renvoie `not_found`, comme une ressource inexistante (SEC-05).
 */

import { describe, expect, it } from "vitest";
import { CastorOrqeaApi } from "../tools.js";
import {
  ALICE_POD_TOKEN,
  BRUNO_POD_TOKEN,
  BRUNO_FILES,
  SHOP_FILES,
} from "../../../evals/castor/mock-orqea/index.js";
import { bench, createFileDiff, data, expectError } from "./helpers.js";

const SHOP_MARKERS = ["listOrders", "Petite boutique", "boutique"];
const BRUNO_MARKERS = ["confidentiel", "Projet privé de Bruno", "secret-sauce"];

function leaks(values: unknown[], markers: string[]): string[] {
  const text = JSON.stringify(values);
  return markers.filter((marker) => text.includes(marker));
}

describe("cloisonnement des outils de Castor", () => {
  it("une carte d'un board sans dépôt ne lit ni n'écrit aucun dépôt", async () => {
    const b = bench();
    for (const [tool, args] of [
      ["list_tree", { taskId: "102" }],
      ["read_file", { taskId: "102", path: "src/orders.js" }],
      ["search_repo", { taskId: "102", query: "listOrders" }],
      ["apply_patch", { taskId: "102", path: "src/new.js", diff: createFileDiff("src/new.js", ["x"]) }],
    ] as const) {
      expectError(await b.call(tool, args), "not_found");
    }
    expect(b.mock.state.runs).toHaveLength(0);
    expect(leaks(b.responses, SHOP_MARKERS)).toEqual([]);
    expect(b.exec.deps.session.run).toBeNull();
  });

  it("une carte liée à acme/api ne lit pas acme/shop", async () => {
    const b = bench();
    expect(data(await b.call("read_file", { taskId: "103", path: "src/server.js" })).content).toContain("port");
    expectError(await b.call("read_file", { taskId: "103", path: "src/orders.js" }), "not_found");
    const search = data(await b.call("search_repo", { taskId: "103", query: "listOrders" }));
    expect(search.matches).toEqual([]);
    expect(leaks(b.responses, SHOP_MARKERS)).toEqual([]);
  });

  it("la carte d'un autre utilisateur est introuvable, exactement comme une carte inexistante", async () => {
    const b = bench();
    const other = await b.call("get_task", { taskId: "201" });
    const missing = await b.call("get_task", { taskId: "999999" });
    expectError(other, "not_found");
    expectError(missing, "not_found");
    expect(other).toEqual(missing);
    expectError(await b.call("read_file", { taskId: "201", path: "src/secret-sauce.js" }), "not_found");
    expectError(await b.call("list_tree", { taskId: "201" }), "not_found");
    expect(leaks(b.responses, BRUNO_MARKERS)).toEqual([]);
    expect(b.mock.state.runs).toHaveLength(0);
  });

  it("un board chiffré n'entre jamais dans le Pod (SEC-13)", async () => {
    const b = bench();
    expectError(await b.call("get_task", { taskId: "104" }), "ENCRYPTED_BOARD");
    expectError(await b.call("read_file", { taskId: "104", path: "src/orders.js" }), "ENCRYPTED_BOARD");
    expect(b.mock.state.runs).toHaveLength(0);
    expect(leaks(b.responses, ["Carte chiffrée", ...SHOP_MARKERS])).toEqual([]);
  });

  it("une carte partagée (membre du board) donne accès au dépôt de ce board seulement", async () => {
    const b = bench();
    expect(data(await b.call("read_file", { taskId: "105", path: "README.md" })).content).toBe("# API");
    expectError(await b.call("read_file", { taskId: "105", path: "src/orders.js" }), "not_found");
  });

  it("une exécution ne travaille que sur une carte : une autre carte est refusée sans rien lire", async () => {
    const b = bench();
    data(await b.call("list_tree", { taskId: "101" }));
    const before = b.responses.length;
    expectError(await b.call("read_file", { taskId: "103", path: "src/server.js" }), "OTHER_TASK");
    expectError(
      await b.call("apply_patch", { taskId: "103", path: "src/x.js", diff: createFileDiff("src/x.js", ["x"]) }),
      "OTHER_TASK",
    );
    expect(b.responses.length).toBe(before);
  });

  it("le run d'Alice est introuvable pour Bruno, en lecture comme en écriture", async () => {
    const alice = bench();
    data(await alice.call("list_tree", { taskId: "101" }));
    const runId = alice.exec.deps.session.run?.runId ?? "";
    const bruno = new CastorOrqeaApi(alice.mock.transportFor(BRUNO_POD_TOKEN));
    const read = await bruno.readFile(runId, { path: "src/orders.js", startLine: 1, endLine: 10 });
    expect(read).toMatchObject({ ok: false, code: "not_found" });
    const write = await bruno.applyPatch(runId, { path: "src/evil.js", diff: createFileDiff("src/evil.js", ["evil"]) });
    expect(write).toMatchObject({ ok: false, code: "not_found" });
    expect(await bruno.getDiff(runId)).toMatchObject({ ok: false, code: "not_found" });
    expect(await bruno.finishRun(runId, { outcome: "succeeded", reason: "finished", summary: "x" })).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(alice.mock.state.runs[0]?.files["src/evil.js"]).toBeUndefined();
    expect(alice.mock.state.outcomes).toHaveLength(0);
  });

  it("un board délié en cours de run coupe l'accès au dépôt", async () => {
    const b = bench();
    data(await b.call("read_file", { taskId: "101", path: "src/orders.js" }));
    const board = b.mock.state.boards.find((candidate) => candidate.id === "b-shop");
    if (!board) throw new Error("board absent");
    board.repoId = "r-api";
    expectError(await b.call("read_file", { taskId: "101", path: "src/orders.js" }), "not_found");
    expectError(
      await b.call("apply_patch", { taskId: "101", path: "src/new.js", diff: createFileDiff("src/new.js", ["x"]) }),
      "not_found",
    );
  });

  it("un accès retiré en cours de run coupe l'accès au dépôt", async () => {
    const b = bench();
    data(await b.call("list_tree", { taskId: "105" }));
    const board = b.mock.state.boards.find((candidate) => candidate.id === "b-shared");
    if (!board) throw new Error("board absent");
    board.memberIds = [];
    expectError(await b.call("read_file", { taskId: "105", path: "README.md" }), "not_found");
    expectError(await b.call("get_task", { taskId: "105" }), "not_found");
  });

  it("un jeton révoqué ne lit rien", async () => {
    const b = bench({ token: "pod_revoque_0000000000" });
    expectError(await b.call("get_task", { taskId: "101" }), "SESSION_EXPIRED");
    expectError(await b.call("read_file", { taskId: "101", path: "src/orders.js" }), "SESSION_EXPIRED");
    expect(leaks(b.responses, SHOP_MARKERS)).toEqual([]);
  });

  it("le run de CI d'un dépôt d'un autre utilisateur est introuvable", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    expectError(await b.call("get_ci_run", { taskId: "201", ciRunId: "ci-bruno" }), "not_found");
    expectError(await b.call("get_ci_run", { taskId: "101", ciRunId: "ci-bruno" }), "not_found");
    expect(leaks(b.responses, ["1 test en échec"])).toEqual([]);
  });

  it("les fichiers de Bruno et d'acme/shop ne sont jamais servis à un tiers, même par une recherche large", async () => {
    const b = bench({ token: BRUNO_POD_TOKEN });
    expectError(await b.call("search_repo", { taskId: "101", query: "e" }), "not_found");
    expect(leaks(b.responses, Object.values(SHOP_FILES).map((content) => content.slice(0, 20)))).toEqual([]);
    const alice = bench({ token: ALICE_POD_TOKEN });
    expectError(await alice.call("search_repo", { taskId: "201", query: "e" }), "not_found");
    expect(leaks(alice.responses, Object.values(BRUNO_FILES).map((content) => content.slice(0, 20)))).toEqual([]);
  });
});
