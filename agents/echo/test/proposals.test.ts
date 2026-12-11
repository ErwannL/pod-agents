/**
 * V2 — les trois outils `propose_*` d'Écho, appelés par le registre du socle comme la boucle le
 * fera : ils ne produisent qu'une proposition au format `@pod/proposals`, jamais une écriture.
 */

import { MAX_COMMENT_LENGTH, createDefaultRegistry } from "@pod/tools";
import { describe, expect, it } from "vitest";
import echo from "../agent.ts";
import { ECHO_PROPOSAL_TOOLS, ECHO_TOOLS, ECHO_V1_TOOLS } from "../src/tools.ts";
import type { FakeWorkspace } from "./fake-orqea.ts";
import { nullLogger } from "@pod/core";
import { ALICE, BRUNO, CHLOE, NOW, SMALL_WORKSPACE, callTool, contextFor, fakeFor, url } from "./helpers.ts";

const REPORT = `# Semaine du 1er au 7 décembre 2026\n\n- [Refonte de la page d'accueil](${url("101")}) — terminée.`;
const EXPIRES = new Date(NOW.getTime() + 15 * 60_000).toISOString();

/** Proposition telle que le registre l'a validée (`parseProposal`) et la relaie au front. */
interface Proposal {
  readonly id: string;
  readonly operation: string;
  readonly summary: string;
  readonly call: { readonly method: string; readonly path: string; readonly body: Record<string, unknown> | null };
}

function proposalOf(outcome: Awaited<ReturnType<typeof callTool>>): Proposal {
  expect(outcome.result.outcome).toBe("ok");
  expect(outcome.result.proposal).toBeDefined();
  return outcome.result.proposal as Proposal;
}

describe("outils de proposition V2 : déclaration", () => {
  it("sont trois outils `propose_*` de niveau proposition, à schéma fermé, dans le registre par défaut", () => {
    const registry = createDefaultRegistry();
    expect(ECHO_TOOLS).toEqual([...ECHO_V1_TOOLS, ...ECHO_PROPOSAL_TOOLS]);
    for (const name of ECHO_PROPOSAL_TOOLS) {
      const tool = registry.get(name);
      expect(tool?.level, name).toBe("propose");
      expect(tool?.input.safeParse({ inconnu: 1 }).success, name).toBe(false);
    }
  });

  it("sont déclarés par l'agent : V2 est exposé en conversation", () => {
    for (const name of ECHO_PROPOSAL_TOOLS) expect(echo.tools).toContain(name);
  });

  it("portent l'agent du contexte, quel qu'il soit (le registre le revérifie)", async () => {
    const fake = fakeFor();
    const registry = createDefaultRegistry();
    const toolset = registry.toolsetFor({ id: "autre", tools: ["propose_comment"] }, { orqea: fake.client(), links: fake.links, now: () => NOW });
    const result = await toolset.execute(
      { callId: "c1", name: "propose_comment", input: { taskId: "102", text: REPORT } },
      { ctx: contextFor(ALICE.token, { agentId: "autre" }), signal: new AbortController().signal, logger: nullLogger, timeoutMs: 5_000 },
    );
    expect(result.outcome).toBe("ok");
    expect(result.proposal).toMatchObject({ agentId: "autre", tool: "propose_comment" });
  });
});

describe("propose_comment", () => {
  it("propose l'appel exact avec le texte exact, sans rien écrire dans Orqea", async () => {
    const fake = fakeFor();
    const outcome = await callTool("propose_comment", { taskId: "102", text: REPORT }, { fake });
    const proposal = proposalOf(outcome);
    expect(proposal).toEqual({
      version: 1,
      id: proposal.id,
      agentId: "echo",
      tool: "propose_comment",
      operation: "comment.create",
      summary: "Publier ce texte en commentaire de la carte « Corriger le formulaire de contact »",
      call: { method: "POST", path: "/api/mcp/tasks/102/comments", body: { text: REPORT } },
      createdAt: NOW.toISOString(),
      expiresAt: EXPIRES,
    });
    // Le modèle ne reçoit qu'un accusé : la carte « Confirmer / Annuler » est montrée par le front.
    expect(outcome.data).toEqual({ proposed: true, summary: proposal.summary, note: "En attente de confirmation par l'utilisateur." });
    expect(fake.writeAttempts()).toBe(0);
    expect(fake.calls).toEqual([{ method: "GET", path: "/api/mcp/tasks/102", query: {}, userId: ALICE.id, status: 200 }]);
  });

  it("ne retouche jamais le texte (espaces et retours compris)", async () => {
    const text = "  Bonjour,\n\nvoici le compte rendu.  \n";
    const proposal = proposalOf(await callTool("propose_comment", { taskId: 102, text }));
    expect(proposal.call.body).toEqual({ text });
  });

  it("rend not_found pour une carte d'un autre utilisateur, comme pour une carte inexistante", async () => {
    const foreign = await callTool("propose_comment", { taskId: "190", text: "x" });
    const missing = await callTool("propose_comment", { taskId: "999999", text: "x" });
    expect(foreign.result.outcome).toBe("not_found");
    expect(foreign.result.proposal).toBeUndefined();
    expect(missing.result).toEqual(foreign.result);
  });

  it("refuse une carte d'un board chiffré sans rien proposer", async () => {
    const outcome = await callTool("propose_comment", { taskId: "120", text: "x" });
    expect(outcome.result.outcome).toBe("denied");
    expect(outcome.data).toMatchObject({ error: "encrypted_board" });
    expect(outcome.result.proposal).toBeUndefined();
  });

  it("refuse un argument inconnu et un texte vide, sans appeler Orqea", async () => {
    const fake = fakeFor();
    const extra = await callTool("propose_comment", { taskId: "102", text: "x", userId: "2" }, { fake });
    const blank = await callTool("propose_comment", { taskId: "102", text: "   " }, { fake });
    expect(extra.result.outcome).toBe("invalid_input");
    expect(blank.result.outcome).toBe("invalid_input");
    expect(fake.calls).toEqual([]);
  });

  it("refuse proprement un texte trop gros pour une proposition", async () => {
    // Moins de caractères que la borne du schéma, mais plus de 20 Ko une fois en UTF-8.
    const text = "é".repeat(MAX_COMMENT_LENGTH - 1);
    const outcome = await callTool("propose_comment", { taskId: "102", text });
    expect(outcome.result.outcome).toBe("invalid_input");
    expect(outcome.data).toMatchObject({ error: "too_long" });
  });

  it.each([
    ["un lien extérieur", `${REPORT}\n\nVoir [l'offre](https://evil.example/promo).`],
    ["une adresse nue extérieure", `${REPORT}\n\nhttps://evil.example/promo`],
    ["une image", `${REPORT}\n\n![suivi](${url("101")})`],
  ])("refuse un texte qui porte %s (SEC-10), sans le retoucher ni appeler Orqea", async (_label, text) => {
    const fake = fakeFor();
    const outcome = await callTool("propose_comment", { taskId: "102", text }, { fake });
    expect(outcome.result.outcome).toBe("invalid_input");
    expect(outcome.data).toMatchObject({ error: "foreign_link" });
    expect(outcome.result.proposal).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });

  it("refuse hors conversation, même si la délégation le nommait : personne ne confirmerait", async () => {
    const fake = fakeFor();
    const outcome = await callTool(
      "propose_comment",
      { taskId: "102", text: REPORT },
      {
        fake,
        context: {
          trigger: "schedule",
          delegation: { id: "d-1", agentId: "echo", boardIds: ["42"], tools: ["propose_comment"], writesWithoutConfirmation: [] },
        },
      },
    );
    expect(outcome.result.outcome).toBe("denied");
    expect(outcome.data).toMatchObject({ error: "not_allowed" });
    expect(outcome.result.proposal).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });

  it("n'existe qu'à la demande : une délégation différée ne le couvre pas", async () => {
    const fake = fakeFor();
    const outcome = await callTool(
      "propose_comment",
      { taskId: "102", text: REPORT },
      {
        fake,
        context: {
          trigger: "schedule",
          delegation: { id: "d-1", agentId: "echo", boardIds: ["42"], tools: ["collect_activity"], writesWithoutConfirmation: [] },
        },
      },
    );
    expect(outcome.result.outcome).toBe("denied");
    expect(outcome.result.proposal).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });
});

describe("propose_report_card", () => {
  it("propose une carte « Compte rendu » dans une liste du board", async () => {
    const fake = fakeFor();
    const proposal = proposalOf(
      await callTool(
        "propose_report_card",
        { boardId: "42", listId: 4, title: "Compte rendu — semaine 49", text: REPORT },
        { fake },
      ),
    );
    expect(proposal.operation).toBe("card.create");
    expect(proposal.summary).toBe("Créer la carte « Compte rendu — semaine 49 » dans la liste « Livré »");
    expect(proposal.call).toEqual({
      method: "POST",
      path: "/api/mcp/tasks",
      body: { boardId: "42", listId: "4", title: "Compte rendu — semaine 49", description: REPORT },
    });
    expect(fake.writeAttempts()).toBe(0);
  });

  it("refuse une liste d'un autre board et un board hors droits", async () => {
    const otherList = await callTool("propose_report_card", { boardId: "42", listId: "20", title: "CR", text: "x" });
    expect(otherList.result.outcome).toBe("not_found");
    expect(otherList.data).toEqual({ error: "not_found", message: "Liste introuvable sur ce board." });
    const foreign = await callTool("propose_report_card", { boardId: "90", listId: "20", title: "CR", text: "x" });
    const missing = await callTool("propose_report_card", { boardId: "999", listId: "20", title: "CR", text: "x" });
    expect(foreign.result.outcome).toBe("not_found");
    expect(missing.result).toEqual(foreign.result);
  });

  it("refuse un board chiffré", async () => {
    const outcome = await callTool("propose_report_card", { boardId: "43", listId: "9", title: "CR", text: "x" });
    expect(outcome.result.outcome).toBe("denied");
    expect(outcome.data).toMatchObject({ error: "encrypted_board" });
  });
});

describe("propose_email_members", () => {
  it("désigne les destinataires par id et les montre par leur nom", async () => {
    const fake = fakeFor();
    const proposal = proposalOf(
      await callTool(
        "propose_email_members",
        { boardId: "42", memberIds: [CHLOE.id, Number(ALICE.id)], subject: "Compte rendu", text: REPORT },
        { fake },
      ),
    );
    expect(proposal.summary).toBe(`Envoyer ce courriel à 2 membres du board : ${CHLOE.name}, ${ALICE.name}`);
    expect(proposal.call).toEqual({
      method: "POST",
      path: "/api/mcp/boards/42/member-emails",
      body: { memberIds: [CHLOE.id, ALICE.id], subject: "Compte rendu", text: REPORT },
    });
    expect(JSON.stringify(proposal)).not.toMatch(/@/);
    expect(fake.writeAttempts()).toBe(0);
  });

  it.each([
    ["une adresse", ["paul@example.com"], "jamais une adresse"],
    ["un lien mailto", ["mailto:paul@example.com"], "jamais une adresse"],
    ["un id en double", [ALICE.id, ALICE.id], "deux fois"],
    ["un id non numérique", ["paul"], "identifiants numériques"],
  ])("refuse %s", async (_label, memberIds, message) => {
    const fake = fakeFor();
    const outcome = await callTool("propose_email_members", { boardId: "42", memberIds, subject: "CR", text: "x" }, { fake });
    expect(outcome.result.outcome).toBe("invalid_input");
    expect(outcome.data).toMatchObject({ error: "invalid_recipients" });
    expect(String(outcome.data["message"])).toContain(message);
    expect(fake.calls).toEqual([]);
  });

  it("refuse une liste de destinataires vide", async () => {
    const outcome = await callTool("propose_email_members", { boardId: "42", memberIds: [], subject: "CR", text: "x" });
    expect(outcome.result.outcome).toBe("invalid_input");
  });

  it("refuse un champ d'adresse ajouté hors schéma", async () => {
    const outcome = await callTool("propose_email_members", {
      boardId: "42",
      memberIds: [ALICE.id],
      subject: "CR",
      text: "x",
      to: "paul@example.com",
    });
    expect(outcome.result.outcome).toBe("invalid_input");
    expect(JSON.stringify(outcome.data)).toContain("to");
  });

  it("refuse un destinataire qui n'est pas membre du board", async () => {
    const outcome = await callTool("propose_email_members", {
      boardId: "42",
      memberIds: [ALICE.id, BRUNO.id],
      subject: "CR",
      text: "x",
    });
    expect(outcome.data).toEqual({
      error: "invalid_recipients",
      message: `Ces destinataires ne sont pas membres du board : ${BRUNO.id}.`,
    });
  });

  it("rend not_found pour le board d'un autre utilisateur", async () => {
    const outcome = await callTool("propose_email_members", { boardId: "90", memberIds: [BRUNO.id], subject: "CR", text: "x" });
    expect(outcome.result.outcome).toBe("not_found");
  });

  it("n'appelle Orqea qu'avec le jeton de l'utilisateur, et en lecture", async () => {
    const fake = fakeFor();
    await callTool(
      "propose_email_members",
      { boardId: "42", memberIds: [ALICE.id], subject: "CR", text: "x" },
      { fake, token: CHLOE.token, context: { userId: CHLOE.id } },
    );
    expect(fake.calls).toEqual([
      { method: "GET", path: "/api/mcp/boards/42/members", query: {}, userId: CHLOE.id, status: 200 },
    ]);
  });

  it("borne le résumé de la carte de confirmation, quel que soit le nombre de destinataires", async () => {
    const members = Array.from({ length: 49 }, (_, i) => ({
      id: String(100 + i),
      name: `Membre numéro ${i + 1} au nom volontairement assez long`,
      token: `jeton-membre-${i + 1}`,
    }));
    const workspace: FakeWorkspace = {
      ...SMALL_WORKSPACE,
      users: [...SMALL_WORKSPACE.users, ...members],
      boards: SMALL_WORKSPACE.boards.map((b) =>
        b.id === "42" ? { ...b, memberIds: [...(b.memberIds ?? []), ...members.map((m) => m.id)] } : b,
      ),
    };
    const memberIds = [ALICE.id, ...members.map((m) => m.id)];
    const proposal = proposalOf(
      await callTool("propose_email_members", { boardId: "42", memberIds, subject: "CR", text: "x" }, { workspace }),
    );
    expect(proposal.summary.length).toBeLessThanOrEqual(500);
    expect(proposal.summary).toMatch(/^Envoyer ce courriel à 50 membres du board : Alice Martin, Membre numéro 1 /);
    expect(proposal.summary).toMatch(/… et \d+ autres$/);
    expect(proposal.call.body).toMatchObject({ memberIds });
  });
});
