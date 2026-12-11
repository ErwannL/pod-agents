/**
 * Outillage commun des tests sans modèle : appel d'un outil de Maestro EXACTEMENT comme la boucle
 * du socle le fait en production — registre par défaut (`createDefaultRegistry`), jeu d'outils de
 * l'agent (`toolsetFor`), vrai client Orqea du socle (`OrqeaClient`), contexte de la passerelle
 * (`createUserContext`) — contre le faux Orqea de Maestro (`fetch` en mémoire).
 */
import { OrqeaClient, createLinkPolicy, nullLogger, type AgentToolset, type ToolExecutionResult } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import type { Proposal } from "@pod/proposals";
import { createDefaultRegistry, type maestro } from "@pod/tools";
import agent from "../../agent.ts";
import { FakeOrqea } from "./fake-orqea.ts";

export const NOW = new Date("2026-12-10T09:00:00.000Z");
export const BASE_URL = "http://orqea.test";

/** Date ISO à `days` jours de NOW (heure fixe 17:00 UTC). */
export const inDays = (days: number): string => {
  const d = new Date(NOW.getTime() + days * 86_400_000);
  d.setUTCHours(17, 0, 0, 0);
  return d.toISOString();
};

export const registry = createDefaultRegistry();

/** Le jeu d'outils de Maestro tel que la passerelle le construit, branché sur un faux Orqea. */
export function toolsetFor(fake: Pick<FakeOrqea, "fetch">, fetchImpl: typeof fetch = fake.fetch): AgentToolset {
  return registry.toolsetFor(agent, {
    orqea: new OrqeaClient({ baseUrl: BASE_URL, fetch: fetchImpl, timeoutMs: 5_000 }),
    links: createLinkPolicy({ publicOrigin: "https://orqea.test" }),
    now: () => NOW,
  });
}

export async function callTool(
  fake: Pick<FakeOrqea, "fetch">,
  token: string,
  name: string,
  input: unknown,
  opts: { locale?: string; fetch?: typeof fetch } = {},
): Promise<ToolExecutionResult> {
  const ctx = createUserContext({ token, user: { id: "1", locale: opts.locale ?? "fr", timeZone: "Europe/Paris" }, agentId: agent.id });
  return toolsetFor(fake, opts.fetch ?? fake.fetch).execute(
    { callId: `test-${name}`, name, input },
    { ctx, signal: new AbortController().signal, logger: nullLogger, timeoutMs: 10_000 },
  );
}

/** Raccourci : la valeur vue par le modèle (JSON mis aux limites par le registre). */
export async function forModel(fake: Pick<FakeOrqea, "fetch">, token: string, name: string, input: unknown): Promise<Record<string, unknown>> {
  return JSON.parse((await callTool(fake, token, name, input)).content) as Record<string, unknown>;
}

/** Codes des problèmes listés dans un message d'échec (`- chemin [code] message`). */
export function issueCodes(result: Record<string, unknown> | ToolExecutionResult): string[] {
  const value: Record<string, unknown> =
    "content" in result && typeof result.content === "string" ? (JSON.parse(result.content) as Record<string, unknown>) : (result as Record<string, unknown>);
  const message = typeof value.message === "string" ? value.message : "";
  return [...message.matchAll(/^- \S+ \[([a-z_.]+)\]/gm)].map((m) => m[1]!);
}

/** Proposition d'un plan montré, et son corps (`POST /api/cards/plan`). */
export function planOf(result: ToolExecutionResult): { proposal: Proposal; body: maestro.PlanBody } {
  if (!result.proposal) throw new Error(`Aucune proposition : ${result.content}`);
  const proposal = result.proposal as Proposal;
  return { proposal, body: proposal.call.body as unknown as maestro.PlanBody };
}

/**
 * Deux utilisateurs, A (Alice) et B (Bruno), sur un même faux Orqea :
 * - `boardA` : à Alice, avec Léa comme membre ;
 * - `boardB` : à Bruno, Alice n'y a pas accès ;
 * - `secretA` : à Alice, chiffré ;
 * - `sharedB` : à Bruno, Alice membre (contrôle positif et règles « pas propriétaire »).
 */
export function seedTwoUsers(options: ConstructorParameters<typeof FakeOrqea>[0] = {}) {
  const fake = new FakeOrqea(options);
  const alice = fake.addUser("Alice");
  const bruno = fake.addUser("Bruno");
  const lea = fake.addUser("Léa");

  const boardA = fake.addBoard("Site v2", alice.id, { memberIds: [lea.id] });
  const aTodo = fake.addList(boardA.id, "À faire");
  const aDoing = fake.addList(boardA.id, "En cours");
  const aDone = fake.addList(boardA.id, "Fait");
  const aUrgent = fake.addLabel(boardA.id, "Urgent");
  const aShipped = fake.addLabel(boardA.id, "Livré");
  const aHigh = fake.addPriority(boardA.id, "Haute");
  const aCards = [
    fake.addCard(aTodo.id, "Maquettes page d'accueil", { memberIds: [alice.id], end: inDays(3), description: "Description longue confidentielle A" }),
    fake.addCard(aTodo.id, "Rédiger les textes", { end: inDays(-2) }),
    fake.addCard(aTodo.id, "Choisir l'hébergeur", { memberIds: [lea.id], labelIds: [aUrgent.id] }),
    fake.addCard(aDoing.id, "Intégration HTML", { memberIds: [alice.id, lea.id], priorityId: aHigh.id, complexity: "medium", end: inDays(10) }),
    fake.addCard(aDone.id, "Cahier des charges", { memberIds: [alice.id], labelIds: [aShipped.id] }),
  ];
  fake.chrono.push({ userId: lea.id, cardId: aCards[3]!.id, seconds: 5400 }, { userId: lea.id, cardId: aCards[2]!.id, seconds: 1800 });

  const boardB = fake.addBoard("Projet secret de Bruno", bruno.id);
  const bTodo = fake.addList(boardB.id, "Backlog B");
  const bLabel = fake.addLabel(boardB.id, "Label B");
  const bPriority = fake.addPriority(boardB.id, "Priorité B");
  const bCards = [fake.addCard(bTodo.id, "Carte confidentielle de B", { memberIds: [bruno.id], description: "Secret B" })];
  fake.addRule(boardB.id, "Règle de B", { type: "card_created" }, [{ type: "labels.add", label_ids: [bLabel.id] }]);

  const secretA = fake.addBoard("Board chiffré d'Alice", alice.id, { encrypted: true });
  const sList = fake.addList(secretA.id, "enc:Zm9v");
  fake.addCard(sList.id, "enc:YmFy");

  const sharedB = fake.addBoard("Board partagé de Bruno", bruno.id, { memberIds: [alice.id] });
  const shList = fake.addList(sharedB.id, "À faire");
  fake.addCard(shList.id, "Carte partagée", { memberIds: [alice.id] });

  return {
    fake,
    users: { alice, bruno, lea },
    tokens: { alice: fake.token(alice.id), bruno: fake.token(bruno.id) },
    boardA: { board: boardA, lists: { todo: aTodo, doing: aDoing, done: aDone }, labels: { urgent: aUrgent, shipped: aShipped }, priorities: { high: aHigh }, cards: aCards },
    boardB: { board: boardB, list: bTodo, label: bLabel, priority: bPriority, cards: bCards },
    secretA: { board: secretA, list: sList },
    sharedB: { board: sharedB, list: shList },
  };
}
