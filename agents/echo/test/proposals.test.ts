import { describe, expect, it } from "vitest";
import {
  echoProposalToolDefinitions,
  proposeComment,
  proposeEmailMembers,
  proposeReportCard,
} from "../src/proposals.js";
import type { ToolCallRecord, ToolContext, Trigger } from "../src/socle.js";
import { ECHO_PROPOSAL_TOOLS, ECHO_V2_TOOLS, echoV2ToolDefinitions } from "../src/tools.js";
import { ALICE, BRUNO, CHLOE, ORIGIN, WEEK, collect, fakeFor, toolContext, url } from "./helpers.js";

function setup(token: string = ALICE.token, trigger?: Trigger, toolCalls: readonly ToolCallRecord[] = []) {
  const fake = fakeFor();
  const base = toolContext(fake, token);
  const ctx: ToolContext = trigger ? { ...base, run: { agentId: "echo", trigger, toolCalls } } : base;
  return { fake, ctx };
}

const REPORT = `# Semaine du 1er au 7 décembre 2026\n\n- [Refonte de la page d'accueil](${url("101")}) — terminée.`;

describe("outils de proposition V2 : déclaration", () => {
  it("sont trois outils `propose_*` de niveau proposition", () => {
    expect(echoProposalToolDefinitions.map((t) => t.name)).toEqual([...ECHO_PROPOSAL_TOOLS]);
    for (const tool of echoProposalToolDefinitions) {
      expect(tool.name.startsWith("propose_")).toBe(true);
      expect(tool.level).toBe("propose");
      expect(tool.inputSchema["additionalProperties"]).toBe(false);
    }
    expect(echoV2ToolDefinitions.map((t) => t.name)).toEqual(["collect_activity", ...ECHO_PROPOSAL_TOOLS]);
    expect(ECHO_V2_TOOLS).toHaveLength(8);
  });

  it("n'exposent ni utilisateur, ni jeton, ni adresse", () => {
    for (const tool of echoProposalToolDefinitions) {
      const props = Object.keys(tool.inputSchema["properties"] as object).map((k) => k.toLowerCase());
      for (const forbidden of ["userid", "ownerid", "token", "email", "emails", "to", "cc", "bcc", "address", "addresses"]) {
        expect(props, tool.name).not.toContain(forbidden);
      }
    }
  });
});

describe("propose_comment", () => {
  it("propose l'appel exact avec le texte exact, sans rien écrire dans Orqea", async () => {
    const { fake, ctx } = setup();
    const result = await proposeComment({ taskId: "102", text: REPORT }, ctx);
    expect(result).toEqual({
      ok: true,
      data: {
        kind: "proposal",
        tool: "propose_comment",
        agentId: "echo",
        summary: "Publier ce texte en commentaire de la carte « Corriger le formulaire de contact »",
        call: { method: "POST", path: "/api/mcp/tasks/102/comments", body: { text: REPORT } },
        preview: { text: REPORT, target: { kind: "task", id: "102", name: "Corriger le formulaire de contact" } },
      },
    });
    expect(fake.writeAttempts()).toBe(0);
    expect(fake.calls.every((c) => c.userId === ALICE.id)).toBe(true);
  });

  it("rend not_found pour une carte d'un autre utilisateur, comme pour une carte inexistante", async () => {
    const { ctx } = setup();
    const foreign = await proposeComment({ taskId: "190", text: "x" }, ctx);
    const missing = await proposeComment({ taskId: "999999", text: "x" }, ctx);
    expect(foreign).toEqual({ ok: false, error: { code: "not_found", message: "Carte introuvable." } });
    expect(missing).toEqual(foreign);
  });

  it("refuse un argument inconnu et un texte vide", async () => {
    const { ctx } = setup();
    expect(await proposeComment({ taskId: "102", text: "x", userId: "2" }, ctx)).toMatchObject({
      ok: false,
      error: { code: "invalid_argument" },
    });
    expect(await proposeComment({ taskId: "102", text: "   " }, ctx)).toMatchObject({ ok: false });
  });

  it("joint le résultat du vérificateur sur le texte proposé", async () => {
    const calls = [await collect(WEEK)];
    const { ctx } = setup(ALICE.token, "chat", calls);
    const good = await proposeComment({ taskId: "102", text: REPORT }, ctx);
    expect(good.ok && good.data.verification).toEqual({ ok: true, issues: [] });
    const bad = await proposeComment({ taskId: "102", text: `${REPORT}\nVoir https://evil.example/x` }, ctx);
    expect(bad.ok && bad.data.verification?.ok).toBe(false);
  });

  it("n'existe qu'à la demande, jamais sous un déclencheur différé", async () => {
    const { ctx } = setup(ALICE.token, "schedule");
    expect(await proposeComment({ taskId: "102", text: REPORT }, ctx)).toMatchObject({
      ok: false,
      error: { code: "invalid_argument" },
    });
  });
});

describe("propose_report_card", () => {
  it("propose une carte « Compte rendu » dans une liste du board", async () => {
    const { fake, ctx } = setup();
    const result = await proposeReportCard(
      { boardId: "42", listId: "4", title: "Compte rendu — semaine 49", text: REPORT },
      ctx,
    );
    expect(result.ok && result.data.call).toEqual({
      method: "POST",
      path: "/api/mcp/tasks",
      body: { boardId: "42", listId: "4", title: "Compte rendu — semaine 49", description: REPORT },
    });
    expect(result.ok && result.data.preview.target).toEqual({ kind: "list", id: "4", name: "Livré" });
    expect(fake.writeAttempts()).toBe(0);
  });

  it("refuse une liste d'un autre board et un board hors droits", async () => {
    const { ctx } = setup();
    expect(await proposeReportCard({ boardId: "42", listId: "20", title: "CR", text: "x" }, ctx)).toEqual({
      ok: false,
      error: { code: "not_found", message: "Liste introuvable sur ce board." },
    });
    expect(await proposeReportCard({ boardId: "90", listId: "20", title: "CR", text: "x" }, ctx)).toEqual({
      ok: false,
      error: { code: "not_found", message: "Board introuvable." },
    });
  });
});

describe("propose_email_members", () => {
  it("désigne les destinataires par id et les montre par leur nom", async () => {
    const { fake, ctx } = setup();
    const result = await proposeEmailMembers(
      { boardId: "42", memberIds: [CHLOE.id, ALICE.id], subject: "Compte rendu", text: REPORT },
      ctx,
    );
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.preview.recipients).toEqual([
      { id: CHLOE.id, name: CHLOE.name },
      { id: ALICE.id, name: ALICE.name },
    ]);
    expect(result.data.call).toEqual({
      method: "POST",
      path: "/api/mcp/boards/42/member-emails",
      body: { memberIds: [CHLOE.id, ALICE.id], subject: "Compte rendu", text: REPORT },
    });
    expect(JSON.stringify(result)).not.toMatch(/@/);
    expect(fake.writeAttempts()).toBe(0);
  });

  it.each([
    ["une adresse", ["paul@example.com"], "jamais une adresse"],
    ["un lien mailto", ["mailto:paul@example.com"], "jamais une adresse"],
    ["un id en double", [ALICE.id, ALICE.id], "deux fois"],
    ["une liste vide", [], "de 1 à 50"],
    ["un id non numérique", ["paul"], "identifiants numériques"],
  ])("refuse %s", async (_label, memberIds, message) => {
    const { ctx } = setup();
    const result = await proposeEmailMembers({ boardId: "42", memberIds, subject: "CR", text: "x" }, ctx);
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(!result.ok && result.error.message).toContain(message);
  });

  it("refuse un champ d'adresse ajouté hors schéma", async () => {
    const { ctx } = setup();
    const result = await proposeEmailMembers(
      { boardId: "42", memberIds: [ALICE.id], subject: "CR", text: "x", to: "paul@example.com" },
      ctx,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_argument", message: "Argument inconnu : to." } });
  });

  it("refuse un destinataire qui n'est pas membre du board", async () => {
    const { ctx } = setup();
    const result = await proposeEmailMembers(
      { boardId: "42", memberIds: [ALICE.id, BRUNO.id], subject: "CR", text: "x" },
      ctx,
    );
    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_argument", message: `Ces destinataires ne sont pas membres du board : ${BRUNO.id}.` },
    });
  });

  it("rend not_found pour le board d'un autre utilisateur", async () => {
    const { ctx } = setup();
    expect(
      await proposeEmailMembers({ boardId: "90", memberIds: [BRUNO.id], subject: "CR", text: "x" }, ctx),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("n'appelle Orqea qu'avec le jeton de l'utilisateur, et en lecture", async () => {
    const { fake, ctx } = setup(CHLOE.token);
    await proposeEmailMembers({ boardId: "42", memberIds: [ALICE.id], subject: "CR", text: "x" }, ctx);
    expect(fake.calls).toEqual([
      { method: "GET", path: "/api/mcp/boards/42/members", query: {}, userId: CHLOE.id, status: 200 },
    ]);
    expect(ORIGIN).toBe(fake.publicOrigin);
  });
});
