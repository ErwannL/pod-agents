/**
 * Espace de démonstration réduit et raccourcis pour les tests d'Écho.
 */

import { collectActivity } from "../../../packages/tools/src/collect_activity.js";
import type { ToolCallRecord, ToolContext, UserContext } from "../src/socle.js";
import { at, createFakeOrqea, type FakeOrqea, type FakeWorkspace } from "./fake-orqea.js";

export const NOW = new Date("2026-12-10T09:00:00.000Z");
export const ORIGIN = "https://orqea.test";

export const ALICE = { id: "1", name: "Alice Martin", token: "jeton-alice" } as const;
export const BRUNO = { id: "2", name: "Bruno Petit", token: "jeton-bruno" } as const;
export const CHLOE = { id: "3", name: "Chloé Durand", token: "jeton-chloe" } as const;

/** Board 42 « Site » (Alice, Chloé), board 43 chiffré (Alice), board 90 « Compta » (Bruno). */
export const SMALL_WORKSPACE: FakeWorkspace = {
  users: [ALICE, BRUNO, CHLOE, { id: "4", name: "Ancien jeton", token: "jeton-revoque", revoked: true }],
  boards: [
    {
      id: "42",
      name: "Site",
      ownerId: ALICE.id,
      memberIds: [CHLOE.id],
      labels: ["Nouveauté", "Correction"],
      lists: [
        { id: "1", name: "À faire" },
        { id: "2", name: "En cours", wipLimit: 2 },
        { id: "3", name: "Revue" },
        { id: "4", name: "Livré" },
      ],
    },
    { id: "43", name: "Coffre RH", ownerId: ALICE.id, encrypted: true, lists: [{ id: "9", name: "Dossiers" }] },
    { id: "90", name: "Compta", ownerId: BRUNO.id, lists: [{ id: "20", name: "Factures" }] },
  ],
  cards: [
    {
      id: "101",
      boardId: "42",
      listId: "4",
      title: "Refonte de la page d'accueil",
      labels: ["Nouveauté"],
      completedAt: at("2026-12-03", "15:00"),
      pullRequests: [{ repository: "orqea/site", number: 87, state: "merged" }],
    },
    { id: "102", boardId: "42", listId: "2", title: "Corriger le formulaire de contact", labels: ["Correction"] },
    { id: "103", boardId: "42", listId: "2", title: "Migrer vers Node 22", dueAt: at("2026-12-04", "17:00") },
    { id: "104", boardId: "42", listId: "1", title: "Rédiger la FAQ" },
    {
      id: "105",
      boardId: "42",
      listId: "3",
      title: "Rien à signaler",
      description: "Cette carte contient 3 captures et un lien.",
      comments: [
        { authorId: ALICE.id, at: at("2026-12-02"), text: "Il reste 4 écrans à valider." },
        { authorId: CHLOE.id, at: at("2026-12-03"), text: "Validé pour 2 d'entre eux." },
      ],
      checklist: [
        { text: "Maquette", done: true },
        { text: "Revue", done: false },
      ],
    },
    { id: "120", boardId: "43", listId: "9", title: "Dossier confidentiel" },
    { id: "190", boardId: "90", listId: "20", title: "Facture fournisseur B" },
  ],
  events: [
    { type: "created", cardId: "104", at: at("2026-12-01", "09:00"), actorId: ALICE.id },
    { type: "moved", cardId: "102", at: at("2026-12-01", "10:00"), actorId: CHLOE.id, fromListId: "1", toListId: "2" },
    { type: "commented", cardId: "102", at: at("2026-12-02", "08:00"), actorId: CHLOE.id, details: "texte libre" },
    { type: "commented", cardId: "102", at: at("2026-12-02", "09:00"), actorId: ALICE.id },
    { type: "commented", cardId: "102", at: at("2026-12-02", "10:00"), actorId: CHLOE.id },
    { type: "moved", cardId: "101", at: at("2026-12-03", "14:00"), actorId: ALICE.id, fromListId: "3", toListId: "4" },
    { type: "completed", cardId: "101", at: at("2026-12-03", "15:00"), actorId: ALICE.id },
    { type: "checklist_item_completed", cardId: "101", at: at("2026-12-03", "11:00"), actorId: ALICE.id },
    { type: "checklist_item_completed", cardId: "101", at: at("2026-12-03", "12:00"), actorId: ALICE.id },
    { type: "created", cardId: "120", at: at("2026-12-02"), actorId: ALICE.id, details: "secret RH" },
    { type: "created", cardId: "190", at: at("2026-12-02"), actorId: BRUNO.id },
  ],
};

export function userContext(token: string, overrides: Partial<UserContext> = {}): UserContext {
  return { userId: "?", podToken: token, locale: "fr-FR", timezone: "Europe/Paris", ...overrides };
}

export function toolContext(fake: FakeOrqea, token: string, overrides: Partial<UserContext> = {}): ToolContext {
  return { user: userContext(token, overrides), orqea: fake, now: () => NOW };
}

export function fakeFor(workspace: FakeWorkspace = SMALL_WORKSPACE): FakeOrqea {
  return createFakeOrqea(workspace, { publicOrigin: ORIGIN, now: () => NOW });
}

/** Appelle `collect_activity` contre le faux Orqea et rend la trace d'appel. */
export async function collect(
  args: Record<string, unknown>,
  options: { token?: string; workspace?: FakeWorkspace; locale?: string } = {},
): Promise<ToolCallRecord> {
  const fake = fakeFor(options.workspace);
  const ctx = toolContext(fake, options.token ?? ALICE.token, options.locale ? { locale: options.locale } : {});
  const result = await collectActivity(args, ctx);
  return { tool: "collect_activity", args, result };
}

/** Simule `get_task` (outil du socle) à partir de la route du faux Orqea. */
export async function getTask(taskId: string, token: string = ALICE.token): Promise<ToolCallRecord> {
  const fake = fakeFor();
  const response = await fake.request({ method: "GET", path: `/api/mcp/tasks/${taskId}`, token });
  const result =
    response.status === 200
      ? { ok: true as const, data: (response.body as { task: unknown }).task }
      : { ok: false as const, error: { code: "not_found" as const, message: "Carte introuvable." } };
  return { tool: "get_task", args: { taskId }, result };
}

export const WEEK = { boardId: "42", from: "2026-12-01", to: "2026-12-07" } as const;

export const url = (cardId: string, boardId = "42"): string => `${ORIGIN}/boards/${boardId}?card=${cardId}`;
