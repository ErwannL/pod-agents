/**
 * Monde du faux Orqea du socle (`evals/support/fakeOrqea.ts`) construit depuis les boards de démo
 * de Maestro (`fixtures/demo-boards.ts`, écrits avec le constructeur des tests de Maestro).
 *
 * Le banc sert ainsi Maestro par le MÊME faux serveur HTTP que les tests de cloisonnement du
 * socle : lectures partagées (`list_boards`, `get_task`…) et lectures de Maestro (`getBoard`,
 * `listBoardCards`, `getBoardWorkload`…) aux formes du catalogue `ORQEA_ROUTES`.
 */
import type { FakeBoard, FakeTask, FakeTokenStatus, FakeWorld } from "../../support/fakeOrqea.ts";
import type { FakeOrqea } from "../../../agents/maestro/test/support/fake-orqea.ts";

/** Couleur des priorités (le constructeur de Maestro n'en a pas). */
const PRIORITY_COLOR = "#888888";

export function toSocleWorld(fake: FakeOrqea, now: Date): FakeWorld {
  const boards: FakeBoard[] = [...fake.boards.values()].map((b) => ({
    id: b.id,
    title: b.title,
    // Le propriétaire d'abord : le faux du socle le reconnaît à cette place (règles, rôle).
    members: [b.ownerId, ...b.memberIds.filter((id) => id !== b.ownerId)],
    encrypted: b.encrypted,
    lists: fake.listsOf(b.id).map((l) => ({ id: l.id, title: l.title, position: l.position })),
    labels: [...fake.labels.values()].filter((l) => l.boardId === b.id).map((l) => ({ id: l.id, title: l.title, color: l.color })),
    priorities: [...fake.priorities.values()]
      .filter((p) => p.boardId === b.id)
      .map((p, position) => ({ id: p.id, title: p.title, color: PRIORITY_COLOR, position })),
    rules: fake.rules
      .filter((r) => r.boardId === b.id)
      .map((r) => ({ id: r.id, name: r.name, trigger: r.trigger, ...(r.conditions !== undefined ? { conditions: r.conditions } : {}), actions: r.actions, enabled: r.enabled })),
  }));

  const tasks: FakeTask[] = boards.flatMap((b) =>
    b.lists.flatMap((l) =>
      fake.cardsOf(l.id).map((c) => ({
        id: c.id,
        boardId: b.id,
        listId: l.id,
        title: c.title,
        description: c.description,
        dueDate: c.end,
        startDate: c.start,
        priorityId: c.priorityId,
        labelIds: [...c.labelIds],
        assignees: [...c.memberIds],
        checklist: c.checklist.map((i) => ({ ...i })),
        position: c.position,
        complexity: c.complexity,
        reminderMinutes: c.reminder,
      })),
    ),
  );

  const tokens: FakeWorld["tokens"] = {};
  for (const t of fake.tokenEntries()) {
    const status: FakeTokenStatus = t.revoked ? "revoked" : "ok";
    tokens[t.token] = { userId: t.userId, status };
  }

  return {
    users: [...fake.users.values()].map((u) => ({ id: u.id, username: u.username, email: u.email })),
    tokens,
    boards,
    tasks,
    activity: [],
    notifications: [],
    timeEntries: fake.chrono.map((e) => ({ userId: e.userId, taskId: e.cardId, seconds: e.seconds })),
    timers: [],
    now: now.toISOString(),
  };
}
