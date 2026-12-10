/**
 * Faux serveur Orqea, en mémoire, qui respecte le contrat de `docs/agents/echo-orqea-contract.md`.
 *
 * Il sert aux tests d'Écho, aux evals sans modèle et au script d'evals avec modèle. Il tient
 * aussi lieu d'implémentation de référence de la route `GET /api/mcp/activity-facts` : la
 * route réelle d'Orqea doit donner les mêmes réponses sur les mêmes données.
 *
 * Règles reproduites : jeton obligatoire (401 sinon), board hors droits = 404 identique à un
 * board inexistant, boards chiffrés jamais lus mais comptés, aucun texte libre d'activité
 * (`details`, corps de commentaire) dans `activity-facts`, plafond de 300 faits puis
 * regroupement par liste. Aucune écriture n'est acceptée : tout POST est refusé et journalisé.
 */

import {
  ACTIVITY_CONTRACT_VERSION,
  ACTIVITY_FACTS_PATH,
  MAX_FACTS,
  MAX_PERIOD_DAYS,
  groupFactsByList,
  type ActivityActor,
  type ActivityBoard,
  type ActivityCard,
  type ActivityFact,
  type ActivityFactType,
  type ActivityFactsResponse,
  type ActivityList,
  type ActivityPullRequest,
  type OrqeaClientPort,
  type OrqeaRequest,
  type OrqeaResponse,
} from "../../../packages/tools/src/collect_activity.js";
import { addDays, daysInclusive, isIsoDate, isValidTimeZone, periodBoundsUtc } from "../src/dates.js";

export interface FakeUser {
  readonly id: string;
  readonly name: string;
  readonly token: string;
  readonly revoked?: boolean;
}

export interface FakeList {
  readonly id: string;
  readonly name: string;
  readonly wipLimit?: number | null;
}

export interface FakeBoard {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
  readonly memberIds?: readonly string[];
  readonly encrypted?: boolean;
  readonly lists: readonly FakeList[];
  readonly labels?: readonly string[];
}

export interface FakeComment {
  readonly authorId: string;
  readonly at: string;
  readonly text: string;
}

export interface FakeCard {
  readonly id: string;
  readonly boardId: string;
  readonly listId: string;
  readonly title: string;
  readonly labels?: readonly string[];
  readonly dueAt?: string | null;
  readonly completedAt?: string | null;
  readonly archived?: boolean;
  readonly deleted?: boolean;
  readonly pullRequests?: readonly ActivityPullRequest[];
  readonly description?: string;
  readonly comments?: readonly FakeComment[];
  readonly checklist?: readonly { readonly text: string; readonly done: boolean }[];
}

export type FakeEventType = "created" | "completed" | "moved" | "commented" | "checklist_item_completed" | "archived";

export interface FakeEvent {
  readonly type: FakeEventType;
  readonly cardId: string;
  readonly at: string;
  readonly actorId: string;
  readonly fromListId?: string;
  readonly toListId?: string;
  /** Texte libre de l'activité (`activities.details`) : ne doit jamais sortir de la route. */
  readonly details?: string;
}

export interface FakeWorkspace {
  readonly users: readonly FakeUser[];
  readonly boards: readonly FakeBoard[];
  readonly cards: readonly FakeCard[];
  readonly events: readonly FakeEvent[];
}

export interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly userId: string | null;
  readonly status: number;
}

export interface FakeOrqea extends OrqeaClientPort {
  readonly calls: FakeCall[];
  /** Nombre d'appels d'écriture reçus (doit rester à 0 : le Pod n'écrit jamais). */
  writeAttempts(): number;
}

export const DEFAULT_PUBLIC_ORIGIN = "https://orqea.test";

const EVENT_TO_FACT: Record<FakeEventType, ActivityFactType> = {
  created: "card_created",
  completed: "card_completed",
  moved: "card_moved",
  commented: "card_commented",
  checklist_item_completed: "checklist_items_completed",
  archived: "card_archived",
};

export function cardUrl(origin: string, boardId: string, cardId: string): string {
  return `${origin}/boards/${boardId}?card=${cardId}`;
}

export function boardUrl(origin: string, boardId: string): string {
  return `${origin}/boards/${boardId}`;
}

function json(status: number, body: unknown): OrqeaResponse {
  // Copie profonde : le client ne doit jamais partager d'objet avec le « serveur ».
  return { status, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) };
}

export function createFakeOrqea(
  workspace: FakeWorkspace,
  options: { readonly publicOrigin?: string; readonly now: () => Date },
): FakeOrqea {
  const origin = options.publicOrigin ?? DEFAULT_PUBLIC_ORIGIN;
  const calls: FakeCall[] = [];

  const userByToken = (token: string): FakeUser | null => {
    const user = workspace.users.find((u) => u.token === token);
    return user && !user.revoked ? user : null;
  };
  const canAccess = (user: FakeUser, board: FakeBoard): boolean =>
    board.ownerId === user.id || (board.memberIds ?? []).includes(user.id);
  const liveCards = (boardId: string): FakeCard[] =>
    workspace.cards.filter((c) => c.boardId === boardId && !c.deleted);
  const nameOf = (userId: string): string => workspace.users.find((u) => u.id === userId)?.name ?? "Membre";
  /** Board accessible et non chiffré, sinon null (404 côté route). */
  const readableBoard = (user: FakeUser, boardId: string): FakeBoard | null => {
    const board = workspace.boards.find((b) => b.id === boardId);
    return board && canAccess(user, board) && !board.encrypted ? board : null;
  };

  function activityFacts(user: FakeUser, query: Readonly<Record<string, string>>): OrqeaResponse {
    const { from, to, timezone, boardId } = query;
    if (!isIsoDate(from) || !isIsoDate(to) || from > to || daysInclusive({ from, to }) > MAX_PERIOD_DAYS) {
      return json(400, { code: "INVALID_PERIOD" });
    }
    if (timezone === undefined || !isValidTimeZone(timezone)) return json(400, { code: "INVALID_TIMEZONE" });
    if (boardId !== undefined && !/^[1-9][0-9]{0,19}$/.test(boardId)) return json(400, { code: "INVALID_BOARD_ID" });

    const accessible = workspace.boards.filter((b) => canAccess(user, b));
    let scanned: FakeBoard[];
    let encryptedBoardsExcluded: number;
    let requestedBoardEncrypted = false;
    if (boardId !== undefined) {
      const board = accessible.find((b) => b.id === boardId);
      if (!board) return json(404, { code: "NOT_FOUND" }); // inexistant ou hors droits : même réponse
      requestedBoardEncrypted = board.encrypted === true;
      scanned = requestedBoardEncrypted ? [] : [board];
      encryptedBoardsExcluded = requestedBoardEncrypted ? 1 : 0;
    } else {
      scanned = accessible.filter((b) => !b.encrypted);
      encryptedBoardsExcluded = accessible.length - scanned.length;
    }

    const { startUtc, endUtc } = periodBoundsUtc({ from, to }, timezone);
    const start = startUtc.toISOString();
    const end = endUtc.toISOString();
    const nowIso = options.now().toISOString();
    const scannedIds = new Set(scanned.map((b) => b.id));
    const cardById = new Map(
      workspace.cards.filter((c) => scannedIds.has(c.boardId) && !c.deleted).map((c) => [c.id, c]),
    );

    // 1. Faits d'activité, agrégés par (type, carte[, listes]).
    const factByKey = new Map<string, { fact: ActivityFact; actors: Set<string> }>();
    const events = workspace.events
      .filter((e) => cardById.has(e.cardId) && e.at >= start && e.at < end)
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (const event of events) {
      const type = EVENT_TO_FACT[event.type];
      const key =
        type === "card_moved" ? `${type}|${event.cardId}|${event.fromListId}|${event.toListId}` : `${type}|${event.cardId}`;
      const existing = factByKey.get(key);
      if (existing) {
        existing.actors.add(event.actorId);
        existing.fact = { ...existing.fact, count: existing.fact.count + 1, lastAt: event.at, actorIds: [...existing.actors] };
      } else {
        const actors = new Set([event.actorId]);
        factByKey.set(key, {
          actors,
          fact: {
            type,
            cardId: event.cardId,
            count: 1,
            firstAt: event.at,
            lastAt: event.at,
            actorIds: [event.actorId],
            ...(type === "card_moved" && event.fromListId !== undefined ? { fromListId: event.fromListId } : {}),
            ...(type === "card_moved" && event.toListId !== undefined ? { toListId: event.toListId } : {}),
          },
        });
      }
    }

    // 2. Cartes en retard à la fin de la période (ou maintenant si la période n'est pas finie).
    const cutoff = end < nowIso ? end : nowIso;
    for (const card of cardById.values()) {
      if (!card.dueAt || card.archived || card.dueAt >= cutoff) continue;
      if (card.completedAt && card.completedAt <= cutoff) continue;
      factByKey.set(`card_overdue|${card.id}`, {
        actors: new Set(),
        fact: { type: "card_overdue", cardId: card.id, count: 1, firstAt: card.dueAt, lastAt: card.dueAt, actorIds: [] },
      });
    }

    const allFacts = [...factByKey.values()]
      .map((v) => v.fact)
      .sort((a, b) => (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : a.cardId.localeCompare(b.cardId)));

    const toCard = (c: FakeCard): ActivityCard => ({
      id: c.id,
      boardId: c.boardId,
      listId: c.listId,
      title: c.title,
      url: cardUrl(origin, c.boardId, c.id),
      labels: [...(c.labels ?? [])],
      dueAt: c.dueAt ?? null,
      completed: Boolean(c.completedAt && c.completedAt <= nowIso),
      archived: c.archived === true,
      pullRequests: [...(c.pullRequests ?? [])],
    });

    const distinct = (type: ActivityFactType): number =>
      new Set(allFacts.filter((f) => f.type === type).map((f) => f.cardId)).size;
    const sum = (type: ActivityFactType): number =>
      allFacts.filter((f) => f.type === type).reduce((n, f) => n + f.count, 0);
    const totals = {
      facts: allFacts.length,
      cardsCreated: distinct("card_created"),
      cardsCompleted: distinct("card_completed"),
      cardsMoved: distinct("card_moved"),
      comments: sum("card_commented"),
      checklistItemsCompleted: sum("checklist_items_completed"),
      cardsArchived: distinct("card_archived"),
      cardsOverdue: distinct("card_overdue"),
      cardsTouched: new Set(allFacts.filter((f) => f.type !== "card_overdue").map((f) => f.cardId)).size,
    };

    const allCards = [...cardById.values()].map(toCard);
    let mode: "facts" | "grouped" = "facts";
    let facts: ActivityFact[] = allFacts;
    let groups: ReturnType<typeof groupFactsByList>["groups"] = [];
    let omittedGroups = 0;
    if (allFacts.length > MAX_FACTS) {
      mode = "grouped";
      ({ groups, omittedGroups } = groupFactsByList(allFacts, allCards));
      facts = [];
    }
    const referenced = new Set<string>([...facts.map((f) => f.cardId), ...groups.flatMap((g) => g.cardIds)]);
    const cards = allCards.filter((c) => referenced.has(c.id)).sort((a, b) => Number(a.id) - Number(b.id));
    const actorIds = new Set(facts.flatMap((f) => f.actorIds));
    const actors: ActivityActor[] = [...actorIds].sort().map((id) => ({ id, name: nameOf(id) }));

    const boards: ActivityBoard[] = scanned.map((b) => ({ id: b.id, name: b.name, url: boardUrl(origin, b.id) }));
    const lists: ActivityList[] = scanned.flatMap((b) =>
      b.lists.map((l) => ({
        id: l.id,
        boardId: b.id,
        name: l.name,
        openCards: liveCards(b.id).filter(
          (c) => c.listId === l.id && !c.archived && !(c.completedAt && c.completedAt <= nowIso),
        ).length,
        wipLimit: l.wipLimit ?? null,
      })),
    );

    const body: ActivityFactsResponse = {
      contractVersion: ACTIVITY_CONTRACT_VERSION,
      scope: boardId === undefined ? "all_boards" : "board",
      period: { from, to, timezone, startUtc: start, endUtc: end },
      generatedAt: nowIso,
      boards,
      encryptedBoardsExcluded,
      requestedBoardEncrypted,
      lists,
      cards,
      actors,
      mode,
      facts,
      groups,
      omittedGroups,
      totals,
    };
    return json(200, body);
  }

  function getTask(user: FakeUser, taskId: string): OrqeaResponse {
    const card = workspace.cards.find((c) => c.id === taskId && !c.deleted);
    const board = card ? readableBoard(user, card.boardId) : null;
    if (!card || !board) return json(404, { code: "NOT_FOUND" });
    const list = board.lists.find((l) => l.id === card.listId);
    const checklist = card.checklist ?? [];
    const comments = card.comments ?? [];
    return json(200, {
      task: {
        id: card.id,
        boardId: card.boardId,
        boardName: board.name,
        listId: card.listId,
        listName: list?.name ?? "",
        title: card.title,
        url: cardUrl(origin, card.boardId, card.id),
        description: card.description ?? "",
        labels: [...(card.labels ?? [])],
        dueAt: card.dueAt ?? null,
        completed: Boolean(card.completedAt),
        checklist: { total: checklist.length, done: checklist.filter((i) => i.done).length, items: checklist },
        commentCount: comments.length,
        comments: comments.map((c) => ({ authorName: nameOf(c.authorId), at: c.at, text: c.text })),
      },
    });
  }

  const routes: Array<{
    readonly pattern: RegExp;
    readonly handle: (user: FakeUser, match: RegExpExecArray, query: Readonly<Record<string, string>>) => OrqeaResponse;
  }> = [
    { pattern: new RegExp(`^${ACTIVITY_FACTS_PATH}$`), handle: (u, _m, q) => activityFacts(u, q) },
    { pattern: /^\/api\/mcp\/tasks\/([1-9][0-9]*)$/, handle: (u, m) => getTask(u, m[1] ?? "") },
    {
      pattern: /^\/api\/mcp\/boards$/,
      handle: (u) => {
        const accessible = workspace.boards.filter((b) => canAccess(u, b));
        return json(200, {
          boards: accessible
            .filter((b) => !b.encrypted)
            .map((b) => ({ id: b.id, name: b.name, url: boardUrl(origin, b.id) })),
          encryptedBoardsExcluded: accessible.filter((b) => b.encrypted).length,
        });
      },
    },
    {
      pattern: /^\/api\/mcp\/boards\/([1-9][0-9]*)\/lists$/,
      handle: (u, m) => {
        const board = readableBoard(u, m[1] ?? "");
        if (!board) return json(404, { code: "NOT_FOUND" });
        return json(200, {
          lists: board.lists.map((l) => ({
            id: l.id,
            name: l.name,
            wipLimit: l.wipLimit ?? null,
            openCards: liveCards(board.id).filter((c) => c.listId === l.id && !c.archived && !c.completedAt).length,
          })),
        });
      },
    },
    {
      pattern: /^\/api\/mcp\/boards\/([1-9][0-9]*)\/labels$/,
      handle: (u, m) => {
        const board = readableBoard(u, m[1] ?? "");
        if (!board) return json(404, { code: "NOT_FOUND" });
        return json(200, { labels: (board.labels ?? []).map((name, i) => ({ id: String(i + 1), name })) });
      },
    },
    {
      pattern: /^\/api\/mcp\/boards\/([1-9][0-9]*)\/members$/,
      handle: (u, m) => {
        const board = workspace.boards.find((b) => b.id === m[1]);
        if (!board || !canAccess(u, board)) return json(404, { code: "NOT_FOUND" });
        const ids = [board.ownerId, ...(board.memberIds ?? [])];
        // Jamais d'adresse : un id et un nom affiché.
        return json(200, { members: ids.map((id) => ({ id, name: nameOf(id) })) });
      },
    },
  ];

  return {
    publicOrigin: origin,
    calls,
    writeAttempts: () => calls.filter((c) => c.method !== "GET").length,
    async request(req: OrqeaRequest): Promise<OrqeaResponse> {
      const query = req.query ?? {};
      const user = userByToken(req.token);
      const record = (status: number): void => {
        calls.push({ method: req.method, path: req.path, query: { ...query }, userId: user?.id ?? null, status });
      };
      if (!user) {
        record(401);
        return json(401, { code: "UNAUTHORIZED" });
      }
      if (req.method !== "GET") {
        record(405);
        return json(405, { code: "METHOD_NOT_ALLOWED" });
      }
      for (const route of routes) {
        const match = route.pattern.exec(req.path);
        if (match) {
          const response = route.handle(user, match, query);
          record(response.status);
          return response;
        }
      }
      record(404);
      return json(404, { code: "NOT_FOUND" });
    },
  };
}

/** Raccourci : un instant UTC à partir d'une date et d'une heure « HH:MM ». */
export function at(date: string, time = "10:00"): string {
  return new Date(`${date}T${time}:00.000Z`).toISOString();
}

export { addDays };
