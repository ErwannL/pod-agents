/**
 * Issue du run enregistrée (réussi, partiel, plafond atteint) et visible par l'administrateur
 * (`agent_run_outcomes` côté Orqea). `finish_run` l'enregistre ; un run jamais terminé est clos par
 * Orqea à son échéance (« plafond atteint », raison `expired`), sans rappel du Pod.
 */

import { describe, expect, it } from "vitest";
import { bench, createFileDiff, data, expectError, openRun } from "./helpers.ts";

const patch = (runId: string) => ({ runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["export const csv = 1;"]) });

describe("issue du run", () => {
  it("réussi : finish_run « complete »", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", patch(runId)));
    const result = data(await b.call("finish_run", { runId, summary: "Fait.", status: "complete" }));
    expect(result).toMatchObject({ finished: true, outcome: "succeeded", recorded: true });
    expect(b.mock.state.outcomes).toEqual([{ runId: "run_1", userId: "u-alice", taskId: "101", outcome: "succeeded", reason: "finished" }]);
    // L'état du run, relu chez Orqea, porte l'issue.
    expect(b.mock.state.runs[0]).toMatchObject({ status: "finished", outcome: { outcome: "succeeded", reason: "finished" } });
  });

  it("partiel : finish_run « partial »", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", patch(runId)));
    data(await b.call("finish_run", { runId, summary: "Moitié faite.", status: "partial" }));
    expect(b.mock.state.outcomes[0]).toMatchObject({ outcome: "partial", reason: "finished_partial" });
  });

  it("plafond atteint : un run jamais terminé est clos par Orqea à son échéance", async () => {
    const b = bench({ mockOptions: { runTtlMs: 30_000 } });
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", patch(runId)));
    b.clock.now += 31_000;
    // Le Pod ne rappelle rien : la tâche d'Orqea suffit.
    expect(b.mock.sweep()).toBe(1);
    expect(b.mock.state.outcomes).toEqual([{ runId: "run_1", userId: "u-alice", taskId: "101", outcome: "cap_reached", reason: "expired" }]);
    expect(b.mock.sweep()).toBe(0);
  });

  it("plafond atteint : plus aucun outil n'écrit, ne termine ni ne propose", async () => {
    const b = bench({ mockOptions: { runTtlMs: 30_000 } });
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", patch(runId)));
    b.clock.now += 31_000;
    expectError(await b.call("apply_patch", { runId, path: "src/more.js", diff: createFileDiff("src/more.js", ["x"]) }), "CAP_REACHED");
    expectError(await b.call("finish_run", { runId, summary: "Trop tard.", status: "complete" }), "CAP_REACHED");
    expectError(await b.call("propose_pull_request", { runId, title: "Export CSV", body: "Corps" }), "CAP_REACHED");
    expect(b.mock.state.runs[0]?.files["src/more.js"]).toBeUndefined();
    expect(b.mock.state.outcomes).toEqual([expect.objectContaining({ outcome: "cap_reached", reason: "expired" })]);
    expect(b.proposals).toHaveLength(0);
  });

  it("une nouvelle ouverture après l'échéance donne un nouveau run", async () => {
    const b = bench({ mockOptions: { runTtlMs: 30_000 } });
    const first = await openRun(b, 101);
    b.clock.now += 31_000;
    const second = await openRun(b, 101);
    expect(second).not.toBe(first);
    expect(b.mock.state.outcomes).toEqual([expect.objectContaining({ runId: first, outcome: "cap_reached" })]);
  });

  it("après finish_run, plus aucune modification n'est possible", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", patch(runId)));
    data(await b.call("finish_run", { runId, summary: "Fait.", status: "complete" }));
    expectError(await b.call("apply_patch", { runId, path: "src/more.js", diff: createFileDiff("src/more.js", ["x"]) }), "RUN_CLOSED");
    expectError(await b.call("finish_run", { runId, summary: "Encore.", status: "complete" }), "RUN_CLOSED");
    expect(b.mock.state.outcomes).toHaveLength(1);
  });

  it("un run inconnu ou d'un autre utilisateur : introuvable, rien n'est enregistré", async () => {
    const b = bench();
    expectError(await b.call("finish_run", { runId: "run_404", summary: "Rien.", status: "partial" }), "not_found");
    expect(b.mock.state.outcomes).toHaveLength(0);
  });
});
