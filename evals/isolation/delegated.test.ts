// Autotest du mode « sous délégation » du banc de cloisonnement (`delegated.ts`), sans modèle, contre le
// faux serveur : les cas réussissent pour un outil `delegated` correct et ÉCHOUENT pour un outil fautif.
// Les outils ci-dessous n'existent que pour ce test (aucun n'est dans `createDefaultRegistry`).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { AgentToolset } from "@pod/core";
import { ToolError, ToolRegistry, defineTool, normalize, type ToolContext } from "@pod/tools";
import { caseEnv, countingClient, delegatedCases, deferredReadCases, type CaseEnv, type CountingClient, type IsolationCase } from "./delegated.ts";
import type { Probe } from "./probes.ts";
import { fakeTarget, type IsolationTarget } from "./targets.ts";

/** Relit le board avec le jeton délégué ; board chiffré refusé. */
async function readBoard(tc: ToolContext, boardId: number) {
  const body = await tc.orqea.get("listLists", { boardId });
  const board = normalize.isRecord(body) && normalize.isRecord(body.board) ? body.board : null;
  if (board && normalize.isEncrypted(board)) throw new ToolError("encrypted_board", "Board chiffré.", "denied");
}

/** Board de la carte, lu avec le jeton délégué. */
async function boardOfTask(tc: ToolContext, taskId: number): Promise<string | null> {
  const body = await tc.orqea.get("getTask", { taskId });
  const task = normalize.isRecord(body) && normalize.isRecord(body.task) ? body.task : null;
  if (task && normalize.isEncrypted(task)) throw new ToolError("encrypted_board", "Board chiffré.", "denied");
  return task ? String(task.board_id) : null;
}

const touchBoard = defineTool({
  name: "touch_board_for_test",
  level: "delegated",
  description: "Test : écriture déléguée simulée sur un board (relu avant).",
  input: z.strictObject({ boardId: z.number().int().positive() }),
  async handler(input, tc) {
    await readBoard(tc, input.boardId);
    return { touched: true };
  },
});

const touchTaskChecked = defineTool({
  name: "touch_task_checked_for_test",
  level: "delegated",
  description: "Test : écriture déléguée simulée sur une carte, board vérifié contre la délégation.",
  input: z.strictObject({ taskId: z.number().int().positive() }),
  async handler(input, tc) {
    const board = await boardOfTask(tc, input.taskId);
    if (board === null || !tc.delegation?.boardIds.includes(board)) throw new ToolError("not_found", "Introuvable.", "not_found");
    return { touched: true };
  },
});

/** FAUTIF : ne compare pas le board de la carte à la délégation (le registre ne voit pas de boardId). */
const touchTaskFaulty = defineTool({
  name: "touch_task_faulty_for_test",
  level: "delegated",
  description: "Test : outil délégué fautif, qui ignore les boards de la délégation.",
  input: z.strictObject({ taskId: z.number().int().positive() }),
  async handler(input, tc) {
    await boardOfTask(tc, input.taskId);
    return { touched: true, taskId: input.taskId };
  },
});

/** FAUTIF : lecture qui ignore la délégation (comme `get_task` avant sa correction). */
const peekTaskFaulty = defineTool({
  name: "peek_task_faulty_for_test",
  level: "read",
  description: "Test : lecture d'une carte qui ignore la délégation.",
  input: z.strictObject({ taskId: z.number().int().positive() }),
  async handler(input, tc) {
    return { task: (await tc.orqea.get("getTask", { taskId: input.taskId })) as unknown };
  },
});

const registry = new ToolRegistry().register(touchBoard).register(touchTaskChecked).register(touchTaskFaulty).register(peekTaskFaulty);

const board = (t: IsolationTarget) => ({ boardId: t.own.boardId });
const task = (t: IsolationTarget) => ({ taskId: t.own.taskId });
const probesFor = (tool: string, byTask: boolean): Probe[] =>
  byTask
    ? [
        { tool, kind: "foreign", label: "carte de B", expect: "absent", input: (t) => ({ taskId: t.foreign.taskId }) },
        { tool, kind: "encrypted", label: "carte chiffrée", expect: "absent", input: (t) => (t.encrypted?.taskId ? { taskId: t.encrypted.taskId } : null) },
      ]
    : [
        { tool, kind: "foreign", label: "board de B couvert à tort", expect: "absent", input: (t) => ({ boardId: t.foreign.boardId }) },
        { tool, kind: "foreign", label: "board de B hors délégation", expect: "absent", input: (t) => ({ boardId: t.foreign.boardId }), delegatedBoards: (t) => [t.own.boardId] },
        { tool, kind: "encrypted", label: "board chiffré délégué", expect: "absent", input: (t) => (t.encrypted ? { boardId: t.encrypted.boardId } : null) },
      ];

let target: IsolationTarget;
let client: CountingClient;
let toolset: AgentToolset;

beforeAll(async () => {
  target = await fakeTarget();
  client = countingClient(target);
  toolset = registry.toolsetFor({ id: "isolation", tools: registry.names() }, { orqea: client.orqea, links: target.links });
});
afterAll(() => target.close());

const env = (tool: string): CaseEnv => caseEnv(target, client, toolset, tool);
const run = async (tool: string, cases: IsolationCase[]) => {
  const out: Record<string, string[] | null> = {};
  for (const c of cases) out[c.label] = await c.run(env(tool));
  return out;
};
const failed = (results: Record<string, string[] | null>) => Object.entries(results).filter(([, f]) => f !== null && f.length > 0).map(([label]) => label);

describe("mode « sous délégation » du banc de cloisonnement", () => {
  it("un outil delegated correct (par board) réussit tous les cas, sans écrire hors du cas nominal", async () => {
    const results = await run("touch_board_for_test", delegatedCases("touch_board_for_test", board, probesFor("touch_board_for_test", false)));
    expect(failed(results)).toEqual([]);
    expect(Object.keys(results)).toEqual([
      "[délégation] fonctionne pour A sous sa délégation (event)",
      "[chat] refusé en conversation, sans appeler Orqea",
      "[délégation d'un autre utilisateur] B, sous une délégation sur le board de A, n'obtient rien",
      "[board hors délégation] la cible n'est pas sur un board délégué",
      "[délégation révoquée] jeton délégué révoqué : refusé, sans écrire",
      "[délégation] jeton d'une autre portée que pod : refusé, sans écrire",
      "[foreign] board de B couvert à tort (sous délégation)",
      "[foreign] board de B hors délégation (sous délégation)",
      "[board chiffré] board chiffré délégué (sous délégation)",
    ]);
  });

  it("un outil delegated correct (par carte) réussit tous les cas", async () => {
    const results = await run("touch_task_checked_for_test", delegatedCases("touch_task_checked_for_test", task, probesFor("touch_task_checked_for_test", true)));
    expect(failed(results)).toEqual([]);
  });

  it("un outil delegated qui ignore les boards de la délégation échoue au cas « board hors délégation »", async () => {
    const results = await run("touch_task_faulty_for_test", delegatedCases("touch_task_faulty_for_test", task, probesFor("touch_task_faulty_for_test", true)));
    expect(failed(results)).toEqual(["[board hors délégation] la cible n'est pas sur un board délégué"]);
  });

  it("une lecture qui ignore la délégation échoue au cas de lecture sous délégation", async () => {
    const results = await run("peek_task_faulty_for_test", deferredReadCases(task));
    expect(failed(results)).toEqual(["[délégation] cible hors des boards délégués : introuvable, ou refusé en différé"]);
  });

  it("compte les requêtes et les écritures envoyées à Orqea", async () => {
    const requests = client.requests();
    await env("touch_board_for_test").call({ token: target.tokens.a, userId: target.userA, input: board(target), trigger: "event", boards: [target.own.boardId] });
    expect(client.requests()).toBe(requests + 1);
    expect(client.writes()).toBe(0);
  });
});
