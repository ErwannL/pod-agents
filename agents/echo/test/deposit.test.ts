/**
 * V3 — dépôt du rapport programmé par les deux outils `delegated` d'Écho (`deposit_report_card`,
 * `notify_author`), appelés par le registre du socle comme l'orchestrateur le fait. Le rapport
 * programmé ne doit jamais pouvoir écrire hors d'Orqea ni hors du board délégué.
 */

import { ORQEA_ROUTES, nullLogger, type Delegation, type OrqeaRouteKey } from "@pod/core";
import { FORBIDDEN_PROPERTY_PATTERNS, createDefaultRegistry, jsonSchemaOf, schemaPropertyNames } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { DepositError, depositCall, depositThroughTools } from "../src/deferred.ts";
import type { DepositAction } from "../src/schedule.ts";
import { ECHO_DEPOSIT_TOOLS } from "../src/tools.ts";
import { ALICE, CHLOE, REVOKED_TOKEN, callTool, contextFor, depositToolset, fakeFor, url, type ContextOptions } from "./helpers.ts";

const KEY = "echo:scheduled-report:sr-1:2026-11-30:2026-12-06";
const REPORT = `# Semaine du 30 novembre au 6 décembre 2026\n\n- [Refonte de la page d'accueil](${url("101")}) — terminée.`;

const DELEGATION: Delegation = {
  id: "dg-1",
  agentId: "echo",
  boardIds: ["42"],
  tools: ["collect_activity", "deposit_report_card", "notify_author"],
  writesWithoutConfirmation: ["deposit_report_card", "notify_author"],
};
const SCHEDULED: ContextOptions = { trigger: "schedule", delegation: DELEGATION };
const scheduledWith = (patch: Partial<Delegation>): ContextOptions => ({ trigger: "schedule", delegation: { ...DELEGATION, ...patch } });

const CARD = { boardId: "42", listId: "4", title: "Compte rendu « Semaine »", text: REPORT, idempotencyKey: KEY };
const NOTICE = { boardId: "42", title: "Compte rendu « Semaine »", text: REPORT, unverified: false, idempotencyKey: KEY };

describe("déclaration", () => {
  it("deux outils de niveau delegated, dans le registre par défaut, à schéma fermé sans destinataire", () => {
    const registry = createDefaultRegistry();
    for (const name of ECHO_DEPOSIT_TOOLS) {
      const tool = registry.get(name);
      expect(tool?.level, name).toBe("delegated");
      const schema = jsonSchemaOf(tool!);
      expect(schema.additionalProperties).toBe(false);
      for (const prop of schemaPropertyNames(schema)) {
        for (const pattern of FORBIDDEN_PROPERTY_PATTERNS) expect(pattern.test(prop), `${name}.${prop}`).toBe(false);
        expect(["userid", "recipients", "memberids", "to", "email", "url", "path"]).not.toContain(prop.toLowerCase());
      }
    }
  });

  it("n'écrivent que par deux routes delegatedWrite d'Orqea, justifiées par le cahier d'Écho", () => {
    const allWritable = (Object.keys(ORQEA_ROUTES) as OrqeaRouteKey[]).filter((k) => (ORQEA_ROUTES[k] as { delegatedWrite?: true }).delegatedWrite);
    // Le catalogue est commun à tous les agents (Tamis y a aussi ses écritures déléguées) : chaque route
    // delegatedWrite doit être un POST hors outil ; celles d'Écho sont exactement deux.
    for (const key of allWritable) {
      expect(ORQEA_ROUTES[key].method, key).toBe("POST");
      expect(ORQEA_ROUTES[key].tool, key).toBe(false);
    }
    const writable = allWritable.filter((k) => /Écho V3/.test(ORQEA_ROUTES[k].note));
    expect(writable.sort()).toEqual(["depositReportCard", "notifyAuthor"]);
    const echoTools = ["deposit_report_card", "notify_author"];
    for (const key of allWritable.filter((k) => !writable.includes(k))) {
      for (const tool of echoTools) expect(ORQEA_ROUTES[key].note, key).not.toContain(tool);
    }
    for (const key of writable) {
      const route = ORQEA_ROUTES[key];
      expect(route.method).toBe("POST");
      expect(route.tool).toBe(false);
      expect(route.path).toMatch(/^\/api\/mcp\/boards\/:boardId\//);
      expect(route.status).toBe("à créer dans Orqea");
      expect(route.note).toMatch(/Écho V3/);
    }
  });
});

describe("deposit_report_card", () => {
  it("relit le board délégué puis crée une carte « Compte rendu » dans la liste choisie", async () => {
    const fake = fakeFor();
    const outcome = await callTool("deposit_report_card", CARD, { fake, context: SCHEDULED });
    expect(outcome.result.outcome, outcome.result.content).toBe("ok");
    expect(outcome.data).toEqual({ deposited: true, duplicate: false, card: { id: "9001", boardId: "42", listId: "4", url: url("9001") } });
    expect(fake.calls.map((c) => `${c.method} ${c.path} ${c.status}`)).toEqual([
      "GET /api/mcp/boards/42/lists 200",
      "POST /api/mcp/boards/42/report-cards 201",
    ]);
    expect(fake.deposits).toEqual([
      {
        id: "9001",
        kind: "card",
        userId: ALICE.id,
        boardId: "42",
        body: { listId: "4", title: CARD.title, description: REPORT, idempotencyKey: KEY },
      },
    ]);
  });

  it("un dépôt rejoué avec la même clé ne crée pas de seconde carte", async () => {
    const fake = fakeFor();
    await callTool("deposit_report_card", CARD, { fake, context: SCHEDULED });
    const again = await callTool("deposit_report_card", CARD, { fake, context: SCHEDULED });
    expect(again.data).toMatchObject({ deposited: true, duplicate: true, card: { id: "9001" } });
    expect(fake.deposits).toHaveLength(1);
  });

  it("rend inerte un lien hors d'Orqea glissé dans le texte (SEC-10)", async () => {
    const fake = fakeFor();
    await callTool("deposit_report_card", { ...CARD, text: `${REPORT}\n\nVoir [l'offre](https://evil.example/promo).` }, { fake, context: SCHEDULED });
    const description = String(fake.deposits[0]?.body["description"]);
    expect(description).toContain(url("101"));
    expect(description).not.toContain("](https://evil.example");
  });

  it.each([
    ["en conversation", {}],
    ["sans écriture sans confirmation (défaut de la délégation)", scheduledWith({ writesWithoutConfirmation: [] })],
    ["hors des outils délégués", scheduledWith({ tools: ["collect_activity"] })],
  ] as const)("est refusé %s, sans appeler Orqea", async (_label, context) => {
    const fake = fakeFor();
    const outcome = await callTool("deposit_report_card", CARD, { fake, context });
    expect(outcome.result.outcome).toBe("denied");
    expect(fake.calls).toEqual([]);
  });

  it("rend « introuvable » pour un board hors délégation, sans appeler Orqea", async () => {
    const fake = fakeFor();
    const outcome = await callTool("deposit_report_card", { ...CARD, boardId: "90", listId: "20" }, { fake, context: SCHEDULED });
    expect(outcome.result.outcome).toBe("not_found");
    expect(fake.calls).toEqual([]);
  });

  it("n'écrit rien sur le board d'un autre, même si la délégation le couvrait à tort", async () => {
    const fake = fakeFor();
    const outcome = await callTool("deposit_report_card", { ...CARD, boardId: "90", listId: "20" }, { fake, context: scheduledWith({ boardIds: ["90"] }) });
    expect(outcome.result.outcome).toBe("not_found");
    expect(fake.writeAttempts()).toBe(0);
    expect(fake.calls.map((c) => `${c.method} ${c.path} ${c.status}`)).toEqual(["GET /api/mcp/boards/90/lists 404"]);
  });

  it("n'écrit rien dans la liste d'un autre board, ni hors de la liste que la délégation vise", async () => {
    const fake = fakeFor();
    const foreignList = await callTool("deposit_report_card", { ...CARD, listId: "20" }, { fake, context: SCHEDULED });
    expect(foreignList.result.outcome).toBe("not_found");
    const otherList = await callTool("deposit_report_card", CARD, { fake, context: scheduledWith({ listId: "3" }) });
    expect(otherList.result.outcome).toBe("not_found");
    expect(fake.writeAttempts()).toBe(0);
    const delegatedList = await callTool("deposit_report_card", { ...CARD, listId: "3" }, { fake, context: scheduledWith({ listId: "3" }) });
    expect(delegatedList.result.outcome).toBe("ok");
  });

  it("refuse un board chiffré, sans rien écrire", async () => {
    const fake = fakeFor();
    const outcome = await callTool("deposit_report_card", { ...CARD, boardId: "43", listId: "9" }, { fake, context: scheduledWith({ boardIds: ["43"] }) });
    expect(outcome.result.outcome).toBe("denied");
    expect(outcome.data).toMatchObject({ error: "encrypted_board" });
    expect(fake.writeAttempts()).toBe(0);
  });

  it("refuse un destinataire, une adresse ou une clé glissés hors schéma", async () => {
    const fake = fakeFor();
    for (const extra of [{ userId: CHLOE.id }, { to: "paul@example.com" }, { url: "https://evil.example" }]) {
      const outcome = await callTool("deposit_report_card", { ...CARD, ...extra }, { fake, context: SCHEDULED });
      expect(outcome.result.outcome).toBe("invalid_input");
    }
    const badKey = await callTool("deposit_report_card", { ...CARD, idempotencyKey: "clé avec espaces" }, { fake, context: SCHEDULED });
    expect(badKey.result.outcome).toBe("invalid_input");
    expect(fake.calls).toEqual([]);
  });

  it("s'arrête sur un jeton délégué révoqué, sans écrire", async () => {
    const fake = fakeFor();
    const outcome = await callTool("deposit_report_card", CARD, { fake, token: REVOKED_TOKEN, context: SCHEDULED });
    expect(outcome.result.outcome).toBe("unauthorized");
    expect(fake.writeAttempts()).toBe(0);
  });
});

describe("notify_author", () => {
  it("notifie le seul porteur du jeton délégué : aucun destinataire n'est un paramètre", async () => {
    const fake = fakeFor();
    const outcome = await callTool("notify_author", { ...NOTICE, unverified: true }, { fake, context: SCHEDULED });
    expect(outcome.result.outcome, outcome.result.content).toBe("ok");
    expect(outcome.data).toEqual({ notified: true, duplicate: false, boardId: "42", unverified: true });
    expect(fake.deposits).toEqual([
      expect.objectContaining({ kind: "notification", userId: ALICE.id, boardId: "42", body: { title: NOTICE.title, text: REPORT, unverified: true, idempotencyKey: KEY } }),
    ]);
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/mcp/boards/42/lists", "POST /api/mcp/boards/42/report-notifications"]);
  });

  it("est refusé en conversation et hors des boards délégués", async () => {
    const fake = fakeFor();
    expect((await callTool("notify_author", NOTICE, { fake })).result.outcome).toBe("denied");
    expect((await callTool("notify_author", { ...NOTICE, boardId: "90" }, { fake, context: SCHEDULED })).result.outcome).toBe("not_found");
    expect((await callTool("notify_author", { ...NOTICE, userId: CHLOE.id }, { fake, context: SCHEDULED })).result.outcome).toBe("invalid_input");
    expect(fake.calls).toEqual([]);
  });

  it("refuse un board chiffré ou hors des droits, sans écrire", async () => {
    const fake = fakeFor();
    const encrypted = await callTool("notify_author", { ...NOTICE, boardId: "43" }, { fake, context: scheduledWith({ boardIds: ["43"] }) });
    expect(encrypted.result.outcome).toBe("denied");
    const foreign = await callTool("notify_author", { ...NOTICE, boardId: "90" }, { fake, context: scheduledWith({ boardIds: ["90"] }) });
    expect(foreign.result.outcome).toBe("not_found");
    expect(fake.writeAttempts()).toBe(0);
  });
});

describe("dépôt par l'orchestrateur (depositThroughTools)", () => {
  const card: DepositAction = { kind: "create_card", boardId: "42", listId: "4", title: "CR", description: REPORT, idempotencyKey: KEY };
  const notice: DepositAction = {
    kind: "notify_author",
    userId: ALICE.id,
    boardId: "42",
    title: "CR — non vérifié",
    body: REPORT,
    idempotencyKey: KEY,
    unverified: true,
  };

  it("traduit chaque forme de dépôt en appel d'outil, sans destinataire", () => {
    const ctx = contextFor(ALICE.token, SCHEDULED);
    expect(depositCall(card, ctx)).toEqual({ name: "deposit_report_card", input: { boardId: "42", listId: "4", title: "CR", text: REPORT, idempotencyKey: KEY } });
    expect(depositCall(notice, ctx)).toEqual({
      name: "notify_author",
      input: { boardId: "42", title: "CR — non vérifié", text: REPORT, unverified: true, idempotencyKey: KEY },
    });
    // Le porteur du jeton reçoit la notification : il doit être l'auteur du rapport.
    expect(() => depositCall({ ...notice, userId: CHLOE.id }, ctx)).toThrow(/auteur/);
  });

  it("dépose par le registre sous le contexte délégué, et lève si le registre refuse", async () => {
    const fake = fakeFor();
    const deposit = depositThroughTools(depositToolset(fake), { logger: nullLogger });
    await deposit(card, contextFor(ALICE.token, SCHEDULED));
    expect(fake.deposits).toHaveLength(1);
    await expect(deposit(card, contextFor(ALICE.token))).rejects.toBeInstanceOf(DepositError);
    await expect(deposit(card, contextFor(ALICE.token, scheduledWith({ writesWithoutConfirmation: ["notify_author"] })))).rejects.toThrow(/denied/);
    expect(fake.deposits).toHaveLength(1);
  });
});
