/**
 * Outillage commun des tests sans modèle : appel direct d'un outil Maestro avec le jeton d'un
 * utilisateur, contre le faux Orqea, comme le ferait la passerelle.
 */
import { createOrqeaReader, maestroTools, type SocleToolResult, type UserContext } from "../../src/socle.js";
import { FakeOrqea } from "./fake-orqea.js";

export const NOW = new Date("2026-12-10T09:00:00.000Z");
export const BASE_URL = "http://orqea.test";

/** Date ISO à `days` jours de NOW (heure fixe 17:00 UTC). */
export const inDays = (days: number): string => {
  const d = new Date(NOW.getTime() + days * 86_400_000);
  d.setUTCHours(17, 0, 0, 0);
  return d.toISOString();
};

let idCounter = 0;

export function runtimeFor(fake: FakeOrqea, token: string) {
  return {
    user: {} as UserContext,
    orqea: createOrqeaReader({ baseUrl: BASE_URL, token, fetch: fake.fetch }),
    now: () => NOW,
    newId: () => `prop-${++idCounter}`,
  };
}

export async function callTool(fake: FakeOrqea, token: string, name: string, input: unknown): Promise<SocleToolResult> {
  const tool = maestroTools.get(name);
  if (!tool) throw new Error(`Outil inconnu : ${name}`);
  return tool.handler(input, runtimeFor(fake, token));
}

/** Raccourci : la valeur vue par le modèle. */
export async function forModel(fake: FakeOrqea, token: string, name: string, input: unknown): Promise<Record<string, unknown>> {
  return (await callTool(fake, token, name, input)).forModel as Record<string, unknown>;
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
