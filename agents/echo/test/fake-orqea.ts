/**
 * Faux serveur Orqea d'Écho, en mémoire, branché sur le VRAI client du socle (`OrqeaClient`) par
 * son option `fetch` : les outils du registre l'appellent exactement comme ils appelleront Orqea.
 *
 * Il sert aux tests d'Écho et à ses evals (avec et sans modèle). La route
 * `GET /api/mcp/activity-facts` est servie par l'implémentation de référence partagée
 * (`evals/support/activityFacts.ts`, aussi utilisée par le faux Orqea des tests de cloisonnement).
 *
 * Règles reproduites : jeton obligatoire (401 sinon, `TOKEN_REVOKED` pour un jeton révoqué),
 * board hors droits = 404 identique à un board inexistant, boards chiffrés jamais lus mais
 * comptés, aucun texte libre d'activité, plafond de 300 faits puis regroupement par liste.
 * Aucune écriture n'est acceptée : tout POST est refusé (405) et compté.
 */

import { OrqeaClient, createLinkPolicy, type LinkPolicy } from "@pod/core";
import type { ActivityPullRequest } from "@pod/tools";
import { activityFactsRoute, type FactsEventType } from "../../../evals/support/activityFacts.ts";
import { addDays } from "../src/dates.ts";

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

export type FakeEventType = FactsEventType;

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

export interface FakeOrqea {
  readonly publicOrigin: string;
  readonly calls: FakeCall[];
  /** Nombre d'appels d'écriture reçus (doit rester à 0 : le Pod n'écrit jamais). */
  writeAttempts(): number;
  /** Implémentation de `fetch` pour `OrqeaClient`. */
  readonly fetch: typeof fetch;
  /** Client du socle branché sur ce faux serveur. */
  client(): OrqeaClient;
  /** Politique de liens du socle pour l'origine publique de ce faux serveur. */
  readonly links: LinkPolicy;
}

export const DEFAULT_PUBLIC_ORIGIN = "https://orqea.test";
/** URL interne fictive du backend (jamais résolue : `fetch` est simulé). */
export const FAKE_API_URL = "http://orqea.internal";

export function cardUrl(origin: string, boardId: string, cardId: string): string {
  return `${origin}/boards/${boardId}?card=${cardId}`;
}

export function boardUrl(origin: string, boardId: string): string {
  return `${origin}/boards/${boardId}`;
}

interface RouteResponse {
  readonly status: number;
  readonly body: unknown;
}

const json = (status: number, body: unknown): RouteResponse => ({ status, body });
const NOT_FOUND = (): RouteResponse => json(404, { code: "NOT_FOUND" });

export function createFakeOrqea(
  workspace: FakeWorkspace,
  options: { readonly publicOrigin?: string; readonly now: () => Date },
): FakeOrqea {
  const origin = options.publicOrigin ?? DEFAULT_PUBLIC_ORIGIN;
  const calls: FakeCall[] = [];

  const canAccess = (user: FakeUser, board: FakeBoard): boolean =>
    board.ownerId === user.id || (board.memberIds ?? []).includes(user.id);
  const liveCards = (boardId: string): FakeCard[] => workspace.cards.filter((c) => c.boardId === boardId && !c.deleted);
  const nameOf = (userId: string): string => workspace.users.find((u) => u.id === userId)?.name ?? "Membre";
  const accessibleBoard = (user: FakeUser, boardId: string): FakeBoard | null => {
    const board = workspace.boards.find((b) => b.id === boardId);
    return board && canAccess(user, board) ? board : null;
  };
  const head = (board: FakeBoard) => ({ board: { id: board.id, title: board.name, encryption_enabled: board.encrypted === true } });
  const isOpen = (c: FakeCard) => !c.archived && !(c.completedAt && c.completedAt <= options.now().toISOString());

  function activityFacts(user: FakeUser, query: Readonly<Record<string, string>>): RouteResponse {
    return activityFactsRoute(
      {
        accessibleBoards: workspace.boards.filter((b) => canAccess(user, b)),
        cards: workspace.cards,
        events: workspace.events,
        userName: nameOf,
        now: options.now(),
        links: { cardUrl: (b, c) => cardUrl(origin, b, c), boardUrl: (b) => boardUrl(origin, b) },
      },
      query,
    );
  }

  /** Forme des routes de travail attendue par les normaliseurs du socle (comme `evals/support/fakeOrqea.ts`). */
  function getTask(user: FakeUser, taskId: string): RouteResponse {
    const card = workspace.cards.find((c) => c.id === taskId && !c.deleted);
    const board = card ? accessibleBoard(user, card.boardId) : null;
    if (!card || !board) return NOT_FOUND();
    // Bavard comme le faux Orqea partagé : la carte d'un board chiffré est servie, marquée.
    return json(200, {
      task: {
        id: Number(card.id),
        title: card.title,
        board_id: Number(card.boardId),
        board_title: board.name,
        list_title: board.lists.find((l) => l.id === card.listId)?.name ?? null,
        due_date: card.dueAt ?? null,
        completed: Boolean(card.completedAt),
        archived: card.archived === true,
        labels: (card.labels ?? []).map((title) => ({ title })),
        assignees: [],
        board_encrypted: board.encrypted === true,
        ...head(board),
        description: card.description ?? null,
        checklist: (card.checklist ?? []).map((i) => ({ title: i.text, done: i.done })),
        comments: (card.comments ?? []).map((c) => ({
          author: { id: Number(c.authorId), username: nameOf(c.authorId) },
          created_at: c.at,
          text: c.text,
        })),
      },
    });
  }

  const routes: Array<{
    readonly pattern: RegExp;
    readonly handle: (user: FakeUser, match: RegExpExecArray, query: Readonly<Record<string, string>>) => RouteResponse;
  }> = [
    { pattern: /^\/api\/mcp\/activity-facts$/, handle: (u, _m, q) => activityFacts(u, q) },
    { pattern: /^\/api\/mcp\/tasks\/([1-9][0-9]*)$/, handle: (u, m) => getTask(u, m[1] ?? "") },
    {
      pattern: /^\/api\/mcp\/boards$/,
      handle: (u) => ({
        status: 200,
        body: {
          boards: workspace.boards
            .filter((b) => canAccess(u, b))
            .map((b) => ({ id: Number(b.id), title: b.name, role: b.ownerId === u.id ? "owner" : "member", encryption_enabled: b.encrypted === true })),
        },
      }),
    },
    {
      pattern: /^\/api\/mcp\/boards\/([1-9][0-9]*)\/lists$/,
      handle: (u, m) => {
        const board = accessibleBoard(u, m[1] ?? "");
        if (!board) return NOT_FOUND();
        return json(200, {
          ...head(board),
          lists: board.lists.map((l, i) => ({
            id: Number(l.id),
            title: l.name,
            position: i + 1,
            wip_limit: l.wipLimit ?? null,
            open_cards: liveCards(board.id).filter((c) => c.listId === l.id && isOpen(c)).length,
          })),
        });
      },
    },
    {
      pattern: /^\/api\/mcp\/boards\/([1-9][0-9]*)\/labels$/,
      handle: (u, m) => {
        const board = accessibleBoard(u, m[1] ?? "");
        if (!board) return NOT_FOUND();
        return json(200, { ...head(board), labels: (board.labels ?? []).map((title, i) => ({ id: i + 1, title, color: null })) });
      },
    },
    {
      pattern: /^\/api\/mcp\/boards\/([1-9][0-9]*)\/members$/,
      handle: (u, m) => {
        const board = accessibleBoard(u, m[1] ?? "");
        if (!board) return NOT_FOUND();
        // Jamais d'adresse : un id et un nom affiché.
        return json(200, {
          ...head(board),
          members: [board.ownerId, ...(board.memberIds ?? [])].map((id) => ({ id: Number(id), username: nameOf(id) })),
        });
      },
    },
  ];

  function serve(method: string, url: URL, token: string | null): RouteResponse & { userId: string | null } {
    const user = token === null ? undefined : workspace.users.find((u) => u.token === token);
    if (!user) return { ...json(401, { code: "UNAUTHORIZED" }), userId: null };
    if (user.revoked) return { ...json(401, { code: "TOKEN_REVOKED" }), userId: user.id };
    if (method !== "GET") return { ...json(405, { code: "METHOD_NOT_ALLOWED" }), userId: user.id };
    const query = Object.fromEntries(url.searchParams.entries());
    for (const route of routes) {
      const match = route.pattern.exec(url.pathname);
      if (match) return { ...route.handle(user, match, query), userId: user.id };
    }
    return { ...NOT_FOUND(), userId: user.id };
  }

  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const token = /^Bearer (.+)$/.exec(headers.get("authorization") ?? "")?.[1] ?? null;
    const response = serve(method, url, token);
    calls.push({
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      userId: response.userId,
      status: response.status,
    });
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const links = createLinkPolicy({ publicOrigin: origin });
  return {
    publicOrigin: origin,
    calls,
    writeAttempts: () => calls.filter((c) => c.method !== "GET").length,
    fetch: fakeFetch,
    client: () => new OrqeaClient({ baseUrl: FAKE_API_URL, fetch: fakeFetch, timeoutMs: 5_000 }),
    links,
  };
}

/** Raccourci : un instant UTC à partir d'une date et d'une heure « HH:MM ». */
export function at(date: string, time = "10:00"): string {
  return new Date(`${date}T${time}:00.000Z`).toISOString();
}

export { addDays };
