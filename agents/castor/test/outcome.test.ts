/**
 * Issue du run enregistrée (réussi, partiel, plafond atteint) et visible par l'administrateur
 * (`agent_run_outcomes` côté Orqea).
 */

import { describe, expect, it } from "vitest";
import { bench, createFileDiff, data, expectError } from "./helpers.js";

const patch = { taskId: "101", path: "src/csv.js", diff: createFileDiff("src/csv.js", ["export const csv = 1;"]) };

describe("issue du run", () => {
  it("réussi : finish « complete »", async () => {
    const b = bench();
    data(await b.call("apply_patch", patch));
    const result = data(await b.call("finish", { taskId: "101", summary: "Fait.", status: "complete" }));
    expect(result).toMatchObject({ finished: true, outcome: "succeeded" });
    expect(b.mock.state.outcomes).toEqual([
      { runId: "run_1", userId: "u-alice", taskId: "101", outcome: "succeeded", reason: "finished" },
    ]);
    expect(b.exec.deps.session.outcome).toEqual({ outcome: "succeeded", reason: "finished", recorded: true });
    expect(b.logger.events).toContainEqual(expect.objectContaining({ event: "castor.run.outcome", outcome: "succeeded", patches: 1 }));
    // finalize ne réécrit pas l'issue.
    expect(await b.exec.finalize("completed")).toEqual({ outcome: "succeeded", reason: "finished", recorded: true });
    expect(b.mock.state.outcomes).toHaveLength(1);
  });

  it("partiel : finish « partial »", async () => {
    const b = bench();
    data(await b.call("apply_patch", patch));
    data(await b.call("finish", { taskId: "101", summary: "Moitié faite.", status: "partial" }));
    expect(b.mock.state.outcomes[0]).toMatchObject({ outcome: "partial", reason: "finished_partial" });
  });

  it("partiel : la boucle s'arrête sans finish", async () => {
    const b = bench();
    data(await b.call("apply_patch", patch));
    expect(await b.exec.finalize("completed")).toEqual({ outcome: "partial", reason: "ended_without_finish", recorded: true });
    expect(b.mock.state.outcomes[0]).toMatchObject({ outcome: "partial", reason: "ended_without_finish" });
  });

  it("plafond atteint : itérations", async () => {
    const b = bench();
    data(await b.call("read_file", { taskId: "101", path: "src/orders.js" }));
    expect(await b.exec.finalize("max_iterations")).toMatchObject({ outcome: "cap_reached", reason: "iterations" });
    expect(b.mock.state.outcomes[0]).toMatchObject({ outcome: "cap_reached", reason: "iterations" });
    expect(b.mock.state.runs[0]?.status).toBe("finished");
  });

  it("plafond atteint : temps du run (côté Pod), plus aucun outil n'agit", async () => {
    const b = bench({ env: { CASTOR_RUN_TIMEOUT_MS: "60000" } });
    data(await b.call("read_file", { taskId: "101", path: "src/orders.js" }));
    b.clock.now += 61_000;
    expectError(await b.call("apply_patch", patch), "CAP_REACHED");
    expectError(await b.call("read_file", { taskId: "101", path: "src/orders.js" }), "CAP_REACHED");
    expect(b.mock.state.runs[0]?.files["src/csv.js"]).toBeUndefined();
    expect(b.mock.state.outcomes).toEqual([
      { runId: "run_1", userId: "u-alice", taskId: "101", outcome: "cap_reached", reason: "time" },
    ]);
    expect(await b.exec.finalize("timeout")).toMatchObject({ outcome: "cap_reached", reason: "time" });
    expect(b.mock.state.outcomes).toHaveLength(1);
  });

  it("plafond atteint : expiration du run côté Orqea", async () => {
    const b = bench({ mockOptions: { runTtlMs: 30_000 } });
    data(await b.call("read_file", { taskId: "101", path: "src/orders.js" }));
    b.clock.now += 31_000;
    expectError(await b.call("apply_patch", patch), "CAP_REACHED");
    expect(b.mock.state.outcomes[0]).toMatchObject({ outcome: "cap_reached", reason: "time" });
  });

  it("aucun run ouvert : rien à enregistrer", async () => {
    const b = bench();
    data(await b.call("get_task", { taskId: "101" }));
    expect(await b.exec.finalize("completed")).toBeNull();
    expect(data(await b.call("finish", { taskId: "101", summary: "Rien.", status: "partial" }))).toMatchObject({ recorded: false });
    expect(b.mock.state.outcomes).toHaveLength(0);
  });

  it("après finish, plus aucune modification n'est possible", async () => {
    const b = bench();
    data(await b.call("apply_patch", patch));
    data(await b.call("finish", { taskId: "101", summary: "Fait.", status: "complete" }));
    expectError(
      await b.call("apply_patch", { taskId: "101", path: "src/more.js", diff: createFileDiff("src/more.js", ["x"]) }),
      "RUN_CLOSED",
    );
    expectError(await b.call("finish", { taskId: "101", summary: "Encore.", status: "complete" }), "RUN_CLOSED");
  });
});
