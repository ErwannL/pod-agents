/**
 * V3, l'orchestrateur seul (sans la passerelle) : `runScheduledReport` avec les pièces de
 * `deferred.ts` — rédaction par `runEcho` sous le contexte délégué (modèle scripté, collecte seule),
 * vérification, puis dépôt par les outils `delegated` du registre contre le faux Orqea d'Écho.
 * Le branchement complet, par l'exécuteur différé de la passerelle, est testé dans `deferred-run.test.ts`.
 */

import { fileURLToPath } from "node:url";
import { createScriptedProvider, loadAgent, type Delegation, type LoadedAgent, type ScriptStep, type ScriptedRequest } from "@pod/core";
import type { CollectActivityData } from "@pod/tools";
import { beforeAll, describe, expect, it } from "vitest";
import { renderReferenceReport } from "../../../evals/echo/reference-report.ts";
import echo from "../agent.ts";
import {
  depositThroughTools,
  echoDepositToolset,
  echoScheduledToolset,
  generateScheduledReport,
  scheduledReportMessage,
} from "../src/deferred.ts";
import { occurrenceOn, runScheduledReport, type ScheduleStore, type ScheduledReport, type ScheduledRunDeps } from "../src/schedule.ts";
import { ALICE, NOW, contextFor, fakeFor } from "./helpers.ts";

let agent: LoadedAgent;
beforeAll(async () => {
  agent = await loadAgent(echo, fileURLToPath(new URL("../", import.meta.url)));
});

const SCHEDULE: ScheduledReport = {
  id: "sr-1",
  boardId: "42",
  authorUserId: ALICE.id,
  delegationId: "dg-1",
  template: "week",
  cadence: { kind: "weekly", weekday: 1 },
  hour: 9,
  minute: 0,
  timezone: "Europe/Paris",
  delivery: { kind: "card", listId: "4" },
  status: "active",
};
const OCCURRENCE = "2026-12-07"; // lundi : la semaine du 30 novembre au 6 décembre
const DELEGATION: Delegation = {
  id: "dg-1",
  agentId: "echo",
  boardIds: ["42"],
  tools: ["collect_activity", "deposit_report_card", "notify_author"],
  writesWithoutConfirmation: ["deposit_report_card", "notify_author"],
};

function memoryStore(): ScheduleStore {
  const state = new Map<string, string>();
  return {
    async claim(key) {
      if (state.has(key)) return false;
      state.set(key, "claimed");
      return true;
    },
    async complete(key) {
      state.set(key, "done");
    },
    async release(key) {
      state.delete(key);
    },
  };
}

const collect: ScriptStep = (req) => {
  // Le cadre de l'échéance est dans la consigne : le modèle collecte le board et la période qu'il y lit.
  const period = /du (\d{4}-\d{2}-\d{2}) au (\d{4}-\d{2}-\d{2})/.exec(req.options.userMessage);
  return { toolCalls: [{ name: "collect_activity", input: { boardId: "42", from: period?.[1], to: period?.[2] } }] };
};

function reference(req: ScriptedRequest): string {
  const result = req.toolResults.find((r) => !r.isError);
  if (!result) throw new Error("aucun résultat d'outil reçu");
  return renderReferenceReport(JSON.parse(result.content) as CollectActivityData, "Compte rendu");
}

function setup(steps: ScriptStep[], delegation: Delegation = DELEGATION) {
  const fake = fakeFor();
  const provider = createScriptedProvider(steps);
  const toolsetDeps = { orqea: fake.client(), links: fake.links, now: () => NOW };
  const deps: ScheduledRunDeps = {
    store: memoryStore(),
    loadDelegation: async () => ({ status: "active", ctx: contextFor(ALICE.token, { trigger: "schedule", delegation }) }),
    checkBoardAccess: async () => "ok",
    generate: (input) =>
      generateScheduledReport(
        {
          agent,
          model: { provider, model: "scripte" },
          linkPolicy: fake.links,
          toolset: echoScheduledToolset(toolsetDeps, echo.resultLimits),
          boardName: "Site",
          now: () => NOW,
        },
        input,
      ),
    deposit: depositThroughTools(echoDepositToolset(toolsetDeps)),
    stopSchedule: async () => {},
  };
  return { fake, provider, deps };
}

describe("rapport programmé de bout en bout", () => {
  it("consigne : le modèle de rapport, le board et la période de l'échéance", () => {
    const message = scheduledReportMessage(SCHEDULE, occurrenceOn(SCHEDULE, OCCURRENCE).period, "Site");
    expect(message.split("\n").slice(0, 3)).toEqual([
      "Modèle : Semaine",
      "Board : « Site » (boardId 42)",
      "Période : du 2026-11-30 au 2026-12-06 inclus (fuseau Europe/Paris)",
    ]);
    expect(message).toMatch(/\nConsigne : /);
  });

  it("rédige sous délégation avec la collecte seule, vérifie, puis dépose une carte et une seule", async () => {
    let good = "";
    const { fake, provider, deps } = setup([
      collect,
      (req) => {
        good = reference(req);
        return { text: good };
      },
    ]);
    const outcome = await runScheduledReport(deps, { schedule: SCHEDULE, occurrenceDate: OCCURRENCE });
    expect(outcome.status).toBe("deposited");
    // Le modèle ne voit ni proposition ni dépôt : la collecte seule.
    expect(provider.requests[0]?.options.tools.map((t) => t.name)).toEqual(["collect_activity"]);
    expect(JSON.stringify(provider.requests)).not.toContain(ALICE.token);
    expect(fake.calls.filter((c) => c.path === "/api/mcp/activity-facts").map((c) => c.query)).toEqual([
      expect.objectContaining({ boardId: "42", from: "2026-11-30", to: "2026-12-06" }),
    ]);
    expect(fake.deposits).toEqual([
      expect.objectContaining({
        kind: "card",
        userId: ALICE.id,
        boardId: "42",
        body: {
          listId: "4",
          title: "Compte rendu « Semaine » du 2026-11-30 au 2026-12-06",
          description: good,
          idempotencyKey: occurrenceOn(SCHEDULE, OCCURRENCE).key,
        },
      }),
    ]);
    const again = await runScheduledReport(deps, { schedule: SCHEDULE, occurrenceDate: OCCURRENCE });
    expect(again.status).toBe("duplicate");
    expect(fake.deposits).toHaveLength(1);
  });

  it("un texte encore fautif après la réécriture n'est pas déposé : son auteur est notifié", async () => {
    const bad = "Cette semaine, 987 cartes ont avancé.";
    const { fake, deps } = setup([collect, { text: bad }, { text: bad }]);
    const outcome = await runScheduledReport(deps, { schedule: SCHEDULE, occurrenceDate: OCCURRENCE });
    expect(outcome.status).toBe("withheld");
    expect(fake.deposits).toHaveLength(1);
    expect(fake.deposits[0]).toMatchObject({ kind: "notification", userId: ALICE.id, boardId: "42", body: { unverified: true } });
    expect(String(fake.deposits[0]?.body["title"])).toMatch(/non vérifié$/);
    expect(fake.calls.some((c) => c.path.endsWith("/report-cards"))).toBe(false);
  });

  it("une rédaction arrêtée par le socle ne dépose rien et libère la période", async () => {
    const { fake, deps } = setup([{ stopReason: "refusal", text: "" }]);
    const outcome = await runScheduledReport(deps, { schedule: SCHEDULE, occurrenceDate: OCCURRENCE });
    expect(outcome).toMatchObject({ status: "failed", error: expect.stringMatching(/interrompue \(refusal\)/) });
    expect(fake.writeAttempts()).toBe(0);
  });

  it("le modèle ne peut ni déposer ni proposer lui-même : ces outils n'existent pas pour lui", async () => {
    const { fake, provider, deps } = setup([
      { toolCalls: [{ name: "deposit_report_card", input: { boardId: "42", listId: "4", title: "x", text: "x", idempotencyKey: "cle-du-modele" } }] },
      { toolCalls: [{ name: "propose_comment", input: { taskId: "102", text: "x" } }] },
      { text: "Rien n'a bougé sur cette période." },
    ]);
    await runScheduledReport(deps, { schedule: SCHEDULE, occurrenceDate: OCCURRENCE });
    // Résultats reçus par le modèle au dernier tour : ses deux tentatives, refusées comme outils inconnus.
    const refused = expect.objectContaining({ isError: true, content: expect.stringContaining("unknown_tool") });
    expect(provider.requests[2]?.toolResults).toEqual([refused, refused]);
    // Seul l'orchestrateur a pu écrire, avec la clé de la période.
    for (const d of fake.deposits) expect(d.body["idempotencyKey"]).toBe(occurrenceOn(SCHEDULE, OCCURRENCE).key);
  });
});
