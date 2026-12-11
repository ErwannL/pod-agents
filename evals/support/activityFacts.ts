// Implémentation de RÉFÉRENCE de la route Orqea `GET /api/mcp/activity-facts` (outil
// `collect_activity` d'Écho ; contrat : docs/agents/echo-orqea-contract.md).
//
// Servie par le faux Orqea partagé (`fakeOrqea.ts`, tests de cloisonnement) et par celui d'Écho
// (`agents/echo/test/fake-orqea.ts`, tests et evals d'Écho). La route réelle d'Orqea doit donner
// les mêmes réponses sur les mêmes données. Règles reproduites :
// - période AAAA-MM-JJ, bornes incluses, dans le fuseau demandé ; 92 jours au plus (400 sinon) ;
// - board hors droits = 404, exactement comme un board inexistant ;
// - boards chiffrés jamais lus, seulement comptés (`encryptedBoardsExcluded`) ;
// - aucun texte libre d'activité (`details`, corps de commentaire) dans la réponse ;
// - 300 faits au plus, au-delà regroupement par liste.

import {
  ACTIVITY_CONTRACT_VERSION,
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
} from "@pod/tools";
import { daysInclusive, isIsoDate, isValidTimeZone, periodBoundsUtc } from "../../agents/echo/src/dates.ts";

export interface FactsList {
  readonly id: string;
  readonly name: string;
  readonly wipLimit?: number | null;
}

export interface FactsBoard {
  readonly id: string;
  readonly name: string;
  readonly encrypted?: boolean;
  readonly lists: readonly FactsList[];
}

export interface FactsCard {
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
}

export type FactsEventType = "created" | "completed" | "moved" | "commented" | "checklist_item_completed" | "archived";

export interface FactsEvent {
  readonly type: FactsEventType;
  readonly cardId: string;
  readonly at: string;
  readonly actorId: string;
  readonly fromListId?: string;
  readonly toListId?: string;
  /** Texte libre de l'activité (`activities.details`) : ne sort JAMAIS de la route. */
  readonly details?: string;
}

export interface ActivityFactsSource {
  /** Boards que le porteur du jeton peut ouvrir (propriétaire ou membre), chiffrés compris. */
  readonly accessibleBoards: readonly FactsBoard[];
  readonly cards: readonly FactsCard[];
  readonly events: readonly FactsEvent[];
  readonly userName: (userId: string) => string;
  readonly now: Date;
  /** Liens publics d'Orqea ; absents, la réponse n'a pas de champ `url` (le Pod calcule les siens). */
  readonly links?: { cardUrl(boardId: string, cardId: string): string; boardUrl(boardId: string): string };
}

export interface RouteResponse {
  readonly status: number;
  readonly body: unknown;
}

const EVENT_TO_FACT: Record<FactsEventType, ActivityFactType> = {
  created: "card_created",
  completed: "card_completed",
  moved: "card_moved",
  commented: "card_commented",
  checklist_item_completed: "checklist_items_completed",
  archived: "card_archived",
};

export function activityFactsRoute(source: ActivityFactsSource, query: Readonly<Record<string, string>>): RouteResponse {
  const { from, to, timezone, boardId } = query;
  if (!isIsoDate(from) || !isIsoDate(to) || from > to || daysInclusive({ from, to }) > MAX_PERIOD_DAYS) {
    return { status: 400, body: { code: "INVALID_PERIOD" } };
  }
  if (timezone === undefined || !isValidTimeZone(timezone)) return { status: 400, body: { code: "INVALID_TIMEZONE" } };
  if (boardId !== undefined && !/^[1-9][0-9]{0,19}$/.test(boardId)) return { status: 400, body: { code: "INVALID_BOARD_ID" } };

  const accessible = source.accessibleBoards;
  let scanned: FactsBoard[];
  let encryptedBoardsExcluded: number;
  let requestedBoardEncrypted = false;
  if (boardId !== undefined) {
    const board = accessible.find((b) => b.id === boardId);
    if (!board) return { status: 404, body: { code: "NOT_FOUND" } }; // inexistant ou hors droits : même réponse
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
  const nowIso = source.now.toISOString();
  const scannedIds = new Set(scanned.map((b) => b.id));
  const cardById = new Map(source.cards.filter((c) => scannedIds.has(c.boardId) && !c.deleted).map((c) => [c.id, c]));

  // 1. Faits d'activité, agrégés par (type, carte[, listes]).
  const factByKey = new Map<string, { fact: ActivityFact; actors: Set<string> }>();
  const events = source.events
    .filter((e) => cardById.has(e.cardId) && e.at >= start && e.at < end)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  for (const event of events) {
    const type = EVENT_TO_FACT[event.type];
    const key = type === "card_moved" ? `${type}|${event.cardId}|${event.fromListId}|${event.toListId}` : `${type}|${event.cardId}`;
    const existing = factByKey.get(key);
    if (existing) {
      existing.actors.add(event.actorId);
      existing.fact = { ...existing.fact, count: existing.fact.count + 1, lastAt: event.at, actorIds: [...existing.actors] };
    } else {
      factByKey.set(key, {
        actors: new Set([event.actorId]),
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

  const toCard = (c: FactsCard): Omit<ActivityCard, "url"> & { url?: string } => ({
    id: c.id,
    boardId: c.boardId,
    listId: c.listId,
    title: c.title,
    ...(source.links ? { url: source.links.cardUrl(c.boardId, c.id) } : {}),
    labels: [...(c.labels ?? [])],
    dueAt: c.dueAt ?? null,
    completed: Boolean(c.completedAt && c.completedAt <= nowIso),
    archived: c.archived === true,
    pullRequests: [...(c.pullRequests ?? [])],
  });

  const distinct = (type: ActivityFactType): number => new Set(allFacts.filter((f) => f.type === type).map((f) => f.cardId)).size;
  const sum = (type: ActivityFactType): number => allFacts.filter((f) => f.type === type).reduce((n, f) => n + f.count, 0);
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
  const actors: ActivityActor[] = [...actorIds].sort().map((id) => ({ id, name: source.userName(id) }));

  const boards: Array<ActivityBoard | Omit<ActivityBoard, "url">> = scanned.map((b) => ({
    id: b.id,
    name: b.name,
    ...(source.links ? { url: source.links.boardUrl(b.id) } : {}),
  }));
  const liveCards = (id: string) => source.cards.filter((c) => c.boardId === id && !c.deleted);
  const lists: ActivityList[] = scanned.flatMap((b) =>
    b.lists.map((l) => ({
      id: l.id,
      boardId: b.id,
      name: l.name,
      openCards: liveCards(b.id).filter((c) => c.listId === l.id && !c.archived && !(c.completedAt && c.completedAt <= nowIso)).length,
      wipLimit: l.wipLimit ?? null,
    })),
  );

  const body: Omit<ActivityFactsResponse, "boards" | "cards"> & { boards: typeof boards; cards: typeof cards } = {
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
  return { status: 200, body };
}
