/**
 * Espace de démonstration réduit et raccourcis pour les tests d'Écho : les outils sont appelés
 * par le registre du socle, avec un vrai `UserContext` et le vrai client Orqea (faux serveur).
 */

import { nullLogger, type AgentToolset, type Delegation, type ToolExecutionResult, type Trigger } from "@pod/core";
import { createUserContext, type UserContext } from "@pod/core/gateway";
import { createDefaultRegistry, type ToolRegistry } from "@pod/tools";
import echo from "../agent.ts";
import { echoDepositToolset } from "../src/deferred.ts";
import { recordOf, type ToolCallRecord } from "../src/records.ts";
import { ECHO_TOOLS } from "../src/tools.ts";
import { at, createFakeOrqea, type FakeOrqea, type FakeWorkspace } from "./fake-orqea.ts";

export const NOW = new Date("2026-12-10T09:00:00.000Z");
export const ORIGIN = "https://orqea.test";

export const ALICE = { id: "1", name: "Alice Martin", token: "jeton-alice" } as const;
export const BRUNO = { id: "2", name: "Bruno Petit", token: "jeton-bruno" } as const;
export const CHLOE = { id: "3", name: "Chloé Durand", token: "jeton-chloe" } as const;
export const REVOKED_TOKEN = "jeton-revoque";

/** Board 42 « Site » (Alice, Chloé), board 43 chiffré (Alice), board 90 « Compta » (Bruno). */
export const SMALL_WORKSPACE: FakeWorkspace = {
  users: [ALICE, BRUNO, CHLOE, { id: "4", name: "Ancien jeton", token: REVOKED_TOKEN, revoked: true }],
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

export function fakeFor(workspace: FakeWorkspace = SMALL_WORKSPACE): FakeOrqea {
  return createFakeOrqea(workspace, { publicOrigin: ORIGIN, now: () => NOW });
}

export interface ContextOptions {
  readonly userId?: string;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly trigger?: Trigger;
  readonly delegation?: Delegation | null;
  /** Agent du contexte (`echo` par défaut). */
  readonly agentId?: string;
}

/** Contexte utilisateur tel que la passerelle le construit (seuls les tests y ont droit). */
export function contextFor(token: string, options: ContextOptions = {}): UserContext {
  return createUserContext({
    token,
    user: {
      id: options.userId ?? ALICE.id,
      locale: options.locale ?? "fr",
      timeZone: options.timeZone ?? "Europe/Paris",
    },
    agentId: options.agentId ?? "echo",
    trigger: options.trigger ?? "chat",
    delegation: options.delegation ?? null,
  });
}

/** Outils déclarés par Écho (V1 et V2), servis par le registre par défaut, avec ses limites de résultat. */
export function echoToolset(fake: FakeOrqea, registry: ToolRegistry = createDefaultRegistry(), now: Date = NOW): AgentToolset {
  return registry.toolsetFor(
    { id: "echo", tools: [...ECHO_TOOLS], resultLimits: echo.resultLimits ?? {} },
    { orqea: fake.client(), links: fake.links, now: () => now },
  );
}

/** Outils de dépôt d'Écho V3 (`delegated`), contre ce faux Orqea. */
export function depositToolset(fake: FakeOrqea): AgentToolset {
  return echoDepositToolset({ orqea: fake.client(), links: fake.links, now: () => NOW });
}

export interface ToolCallOutcome {
  readonly result: ToolExecutionResult;
  readonly record: ToolCallRecord;
  /** Contenu JSON relu (données, ou `{ error, message }`). */
  readonly data: Record<string, unknown>;
}

/** Appelle un outil d'Écho comme le ferait la boucle `runAgent`. */
export async function callTool(
  name: string,
  input: unknown,
  options: { token?: string; fake?: FakeOrqea; workspace?: FakeWorkspace; context?: ContextOptions } = {},
): Promise<ToolCallOutcome> {
  const fake = options.fake ?? fakeFor(options.workspace);
  const toolset = name === "deposit_report_card" || name === "notify_author" ? depositToolset(fake) : echoToolset(fake);
  const call = { callId: `call_${name}`, name, input };
  const result = await toolset.execute(call, {
    ctx: contextFor(options.token ?? ALICE.token, options.context),
    signal: new AbortController().signal,
    logger: nullLogger,
    timeoutMs: 10_000,
  });
  return { result, record: recordOf(call, result), data: JSON.parse(result.content) as Record<string, unknown> };
}

/** Appelle `collect_activity` contre le faux Orqea et rend la trace d'appel. */
export async function collect(
  args: Record<string, unknown>,
  options: { token?: string; workspace?: FakeWorkspace; locale?: string } = {},
): Promise<ToolCallRecord> {
  const { record } = await callTool("collect_activity", args, {
    ...(options.token ? { token: options.token } : {}),
    ...(options.workspace ? { workspace: options.workspace } : {}),
    ...(options.locale ? { context: { locale: options.locale } } : {}),
  });
  return record;
}

/** Appelle `get_task` (outil partagé du socle) contre le faux Orqea. */
export async function getTask(taskId: string, token: string = ALICE.token): Promise<ToolCallRecord> {
  return (await callTool("get_task", { taskId: Number(taskId) }, { token })).record;
}

export const WEEK = { boardId: "42", from: "2026-12-01", to: "2026-12-07" } as const;

export const url = (cardId: string, boardId = "42"): string => `${ORIGIN}/boards/${boardId}?card=${cardId}`;
