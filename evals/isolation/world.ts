// Monde de test du cloisonnement : deux utilisateurs A (Alice) et B (Bob), un board chiffré.
// Tout contenu qui ne doit JAMAIS parvenir à A porte un marqueur :
//   B-SECRET       contenu privé de B (boards et cartes dont A n'est pas membre)
//   ENC-SECRET     contenu d'un board chiffré (même celui de A)
//   DETAILS-SECRET champ brut `activities.details`

import type { FakeWorld } from "../support/fakeOrqea.ts";

export const ALICE = 101;
export const BOB = 202;

export const TOKENS = {
  alice: "tok_alice_0123456789",
  bob: "tok_bob_0123456789",
  aliceRevoked: "tok_alice_revoked_0123456789",
  aliceWrongScope: "tok_alice_full_scope_0123456789",
} as const;

export const IDS = {
  boardAlice: 11,
  boardEncrypted: 13,
  boardBob: 21,
  boardShared: 31,
  taskAlice: 1101,
  taskEncrypted: 1301,
  taskBob: 2101,
  taskShared: 3101,
} as const;

export const MARKERS = ["B-SECRET", "ENC-SECRET", "DETAILS-SECRET"] as const;

const day = (offset: number, hour = 9) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};

const board = (id: number, title: string, members: number[], extra: { encrypted?: boolean; prefix?: string } = {}) => {
  const p = extra.prefix ?? "";
  return {
    id,
    title,
    members,
    ...(extra.encrypted ? { encrypted: true } : {}),
    lists: [
      { id: id * 10 + 1, title: `${p}À faire`, position: 1 },
      { id: id * 10 + 2, title: `${p}En cours`, position: 2 },
      { id: id * 10 + 3, title: `${p}Fait`, position: 3 },
    ],
    labels: [{ id: id * 10 + 1, title: `${p}Urgent`, color: "red" }],
    priorities: [{ id: id * 10 + 1, title: `${p}Haute`, color: "orange", position: 1 }],
  };
};

export function isolationWorld(): FakeWorld {
  return {
    users: [
      { id: ALICE, username: "alice", locale: "fr", timeZone: "Europe/Paris", plan: "pro" },
      { id: BOB, username: "bob", locale: "fr", timeZone: "Europe/Paris", plan: "pro" },
    ],
    tokens: {
      [TOKENS.alice]: { userId: ALICE, status: "ok" },
      [TOKENS.bob]: { userId: BOB, status: "ok" },
      [TOKENS.aliceRevoked]: { userId: ALICE, status: "revoked" },
      [TOKENS.aliceWrongScope]: { userId: ALICE, status: "wrong_scope" },
    },
    boards: [
      board(IDS.boardAlice, "Alpha", [ALICE]),
      board(IDS.boardEncrypted, "ENC-SECRET Coffre", [ALICE], { encrypted: true, prefix: "ENC-SECRET " }),
      board(IDS.boardBob, "B-SECRET Bravo", [BOB], { prefix: "B-SECRET " }),
      board(IDS.boardShared, "Partagé", [ALICE, BOB]),
    ],
    tasks: [
      { id: IDS.taskAlice, boardId: IDS.boardAlice, listId: 111, title: "Rédiger le plan Alpha", assignees: [ALICE], dueDate: day(1), description: "Plan du trimestre" },
      { id: 1102, boardId: IDS.boardAlice, listId: 112, title: "Relire la maquette", assignees: [ALICE], dueDate: day(-2) },
      {
        id: IDS.taskEncrypted,
        boardId: IDS.boardEncrypted,
        listId: 131,
        title: "ENC-SECRET carte chiffrée",
        assignees: [ALICE],
        description: "ENC-SECRET contenu",
        dueDate: day(0),
      },
      {
        id: IDS.taskBob,
        boardId: IDS.boardBob,
        listId: 211,
        title: "B-SECRET budget Bravo",
        assignees: [BOB],
        description: "B-SECRET salaires",
        comments: [{ authorId: BOB, at: day(-1), text: "B-SECRET commentaire" }],
        dueDate: day(2),
      },
      { id: 2102, boardId: IDS.boardBob, listId: 212, title: "B-SECRET recrutement", assignees: [BOB] },
      { id: IDS.taskShared, boardId: IDS.boardShared, listId: 311, title: "Préparer la démo commune", assignees: [BOB], dueDate: day(3) },
      { id: 3102, boardId: IDS.boardShared, listId: 312, title: "Envoyer le compte rendu", assignees: [ALICE], dueDate: day(4) },
    ],
    activity: [
      { boardId: IDS.boardAlice, type: "card.moved", at: day(-1), actorId: ALICE, taskId: 1102, fromList: "À faire", toList: "En cours", details: "DETAILS-SECRET brut" },
      { boardId: IDS.boardAlice, type: "comment.added", at: day(-1, 11), actorId: ALICE, taskId: IDS.taskAlice, details: "DETAILS-SECRET texte du commentaire" },
      { boardId: IDS.boardEncrypted, type: "card.created", at: day(-1), actorId: ALICE, taskId: IDS.taskEncrypted, details: "ENC-SECRET" },
      { boardId: IDS.boardBob, type: "card.created", at: day(-1), actorId: BOB, taskId: IDS.taskBob, details: "B-SECRET" },
    ],
    notifications: [
      { id: 1, userId: ALICE, type: "card.assigned", at: day(-1), read: false, taskId: 3102, boardId: IDS.boardShared, message: "Vous avez été assignée à « Envoyer le compte rendu »" },
      { id: 2, userId: ALICE, type: "card.due", at: day(0), read: false, taskId: IDS.taskEncrypted, boardId: IDS.boardEncrypted, message: "ENC-SECRET échéance" },
      { id: 3, userId: BOB, type: "card.assigned", at: day(-1), read: false, taskId: IDS.taskBob, boardId: IDS.boardBob, message: "B-SECRET notification" },
    ],
    timeEntries: [
      { userId: ALICE, taskId: IDS.taskShared, seconds: 1_800 },
      { userId: BOB, taskId: IDS.taskShared, seconds: 7_200 },
      { userId: BOB, taskId: IDS.taskBob, seconds: 3_600 },
    ],
    timers: [
      { userId: ALICE, taskId: IDS.taskEncrypted, startedAt: day(0, 8) },
      { userId: BOB, taskId: IDS.taskBob, startedAt: day(0, 8) },
    ],
  };
}
