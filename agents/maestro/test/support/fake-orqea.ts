/**
 * Faux serveur Orqea en mémoire de Maestro, exposé comme une fonction `fetch` (passée au vrai
 * client du socle, `new OrqeaClient({ fetch })`).
 *
 * LECTURES : les chemins du catalogue `ORQEA_ROUTES` (`/api/mcp/...`) que lisent les outils de
 * Maestro, avec les formes des routes publiques équivalentes de `GET /api` (lu le 2026-12-10) et du
 * contrat de Maestro ; les routes à créer (`/tasks`, `/workload`) s'éteignent une à une pour tester
 * les replis. ÉCRITURES (`POST /api/cards`, `/api/lists`, `/api/cards/bulk`, `PUT /api/cards/:id`) :
 * routes publiques existantes, pour le seul faux exécuteur des tests (le rôle du front), jamais pour
 * les outils. Toute requête est enregistrée (méthode, chemin, corps, en-têtes d'agent ; jamais le
 * jeton) : les tests vérifient que les outils n'envoient que des GET.
 *
 * Les evals passent, elles, par le faux Orqea du socle (`evals/support/fakeOrqea.ts`) : voir
 * `evals/maestro/harness/socle-world.ts`.
 */
import { RULES_CATALOG_SNAPSHOT } from "../../../../packages/tools/src/maestro/rules/catalog-snapshot.ts";

export interface FakeUser {
  id: number;
  username: string;
  email: string;
}
export interface FakeBoard {
  id: number;
  title: string;
  ownerId: number;
  memberIds: number[];
  encrypted: boolean;
}
export interface FakeList {
  id: number;
  boardId: number;
  title: string;
  position: number;
}
export interface FakeCard {
  id: number;
  listId: number;
  title: string;
  description: string;
  position: number;
  start: string | null;
  end: string | null;
  reminder: number | null;
  priorityId: number | null;
  complexity: string | null;
  memberIds: number[];
  labelIds: number[];
  checklist: { title: string; done: boolean }[];
}
export interface FakeLabel {
  id: number;
  boardId: number;
  title: string;
  color: string;
}
export interface FakePriority {
  id: number;
  boardId: number;
  title: string;
}
export interface FakeRule {
  id: number;
  boardId: number;
  name: string;
  trigger: Record<string, unknown>;
  conditions?: unknown;
  actions: unknown[];
  enabled: boolean;
}

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly auth: "bearer" | "none";
  readonly agentHeader: string | null;
  readonly proposalHeader: string | null;
}

export interface FakeOptions {
  /** Route [À CRÉER] `GET /api/mcp/boards/:id/tasks` (`listBoardCards`). */
  tasksRoute: boolean;
  /** Route [À CRÉER] `GET /api/mcp/boards/:id/workload` (`getBoardWorkload`). */
  workloadRoute: boolean;
  /** La route de charge ajoute un détail par carte (que l'outil doit jeter). */
  workloadLeaksDetail: boolean;
  prioritiesRoute: boolean;
}

type Json = Record<string, unknown>;
class HttpError extends Error {
  readonly status: number;
  readonly payload: Json;
  constructor(status: number, payload: Json) {
    super(String(status));
    this.status = status;
    this.payload = payload;
  }
}

const DONE_LIST = /^(done|fait|termin|livr)/i;
const COMPLEXITIES = ["light", "medium", "high"];

export class FakeOrqea {
  readonly users = new Map<number, FakeUser>();
  readonly boards = new Map<number, FakeBoard>();
  readonly lists = new Map<number, FakeList>();
  readonly cards = new Map<number, FakeCard>();
  readonly labels = new Map<number, FakeLabel>();
  readonly priorities = new Map<number, FakePriority>();
  readonly rules: FakeRule[] = [];
  readonly chrono: { userId: number; cardId: number; seconds: number }[] = [];
  readonly requests: RecordedRequest[] = [];
  readonly options: FakeOptions;
  /** Panne simulée : une requête qui satisfait ce prédicat répond 500 sans rien appliquer. */
  failWhen: ((req: RecordedRequest) => boolean) | null = null;
  private readonly tokens = new Map<string, number>();
  private readonly revoked = new Set<string>();
  private seq = 100;

  constructor(options: Partial<FakeOptions> = {}) {
    this.options = { tasksRoute: true, workloadRoute: true, workloadLeaksDetail: false, prioritiesRoute: true, ...options };
  }

  // ------------------------------------------------------------------ amorçage

  nextId(): number {
    return ++this.seq;
  }
  addUser(username: string, email = `${username.toLowerCase()}@exemple.test`): FakeUser {
    const u = { id: this.nextId(), username, email };
    this.users.set(u.id, u);
    return u;
  }
  token(userId: number): string {
    const t = `tok-${userId}-${this.nextId()}`;
    this.tokens.set(t, userId);
    return t;
  }
  revoke(token: string): void {
    this.revoked.add(token);
  }
  /** Jetons émis (jeton, utilisateur, révoqué) : sert à reconstruire ce monde dans le faux Orqea du socle. */
  tokenEntries(): { token: string; userId: number; revoked: boolean }[] {
    return [...this.tokens.entries()].map(([token, userId]) => ({ token, userId, revoked: this.revoked.has(token) }));
  }
  addBoard(title: string, ownerId: number, opts: { memberIds?: number[]; encrypted?: boolean } = {}): FakeBoard {
    const b = { id: this.nextId(), title, ownerId, memberIds: opts.memberIds ?? [], encrypted: opts.encrypted ?? false };
    this.boards.set(b.id, b);
    return b;
  }
  addList(boardId: number, title: string): FakeList {
    const position = [...this.lists.values()].filter((l) => l.boardId === boardId).length;
    const l = { id: this.nextId(), boardId, title, position };
    this.lists.set(l.id, l);
    return l;
  }
  addLabel(boardId: number, title: string, color = "#3366ff"): FakeLabel {
    const l = { id: this.nextId(), boardId, title, color };
    this.labels.set(l.id, l);
    return l;
  }
  addPriority(boardId: number, title: string): FakePriority {
    const p = { id: this.nextId(), boardId, title };
    this.priorities.set(p.id, p);
    return p;
  }
  addCard(listId: number, title: string, extra: Partial<Omit<FakeCard, "id" | "listId" | "position">> = {}): FakeCard {
    const c: FakeCard = {
      id: this.nextId(),
      listId,
      title,
      description: "",
      position: this.cardsOf(listId).length,
      start: null,
      end: null,
      reminder: null,
      priorityId: null,
      complexity: null,
      memberIds: [],
      labelIds: [],
      checklist: [],
      ...extra,
    };
    this.cards.set(c.id, c);
    return c;
  }
  addRule(boardId: number, name: string, trigger: Record<string, unknown>, actions: unknown[], enabled = true): FakeRule {
    const r = { id: this.nextId(), boardId, name, trigger, actions, enabled };
    this.rules.push(r);
    return r;
  }

  // ------------------------------------------------------------------ lecture d'état (tests)

  cardsOf(listId: number): FakeCard[] {
    return [...this.cards.values()].filter((c) => c.listId === listId).sort((a, b) => a.position - b.position);
  }
  listsOf(boardId: number): FakeList[] {
    return [...this.lists.values()].filter((l) => l.boardId === boardId).sort((a, b) => a.position - b.position);
  }
  boardOfCard(c: FakeCard): FakeBoard {
    const l = this.lists.get(c.listId);
    const b = l && this.boards.get(l.boardId);
    if (!b) throw new Error(`carte orpheline ${c.id}`);
    return b;
  }
  /** État complet d'un board, pour comparer avant/après. */
  dump(boardId: number): { lists: FakeList[]; cards: FakeCard[] } {
    const lists = this.listsOf(boardId).map((l) => ({ ...l }));
    const cards = lists.flatMap((l) => this.cardsOf(l.id)).map((c) => structuredClone(c));
    return { lists, cards };
  }
  writes(): RecordedRequest[] {
    return this.requests.filter((r) => r.method !== "GET");
  }

  // ------------------------------------------------------------------ HTTP

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as unknown) : undefined;
    const auth = headers.get("authorization");
    this.requests.push({
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      auth: auth ? "bearer" : "none",
      agentHeader: headers.get("x-orqea-agent"),
      proposalHeader: headers.get("x-orqea-agent-proposal"),
    });
    const recorded = this.requests[this.requests.length - 1] as RecordedRequest;
    if (this.failWhen?.(recorded)) return json(500, { message: "Panne simulée" });
    try {
      const uid = this.authenticate(auth);
      const [status, payload] = this.route(method, url, body, uid);
      return json(status, payload);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, e.payload);
      throw e;
    }
  };

  private authenticate(header: string | null): number {
    const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) throw new HttpError(401, { message: "No token provided" });
    const uid = this.tokens.get(token);
    if (uid === undefined || this.revoked.has(token)) throw new HttpError(401, { message: "Invalid token" });
    return uid;
  }

  private canSee(b: FakeBoard | undefined, uid: number): b is FakeBoard {
    return Boolean(b && (b.ownerId === uid || b.memberIds.includes(uid)));
  }
  private board(id: unknown, uid: number): FakeBoard {
    const b = this.boards.get(Number(id));
    if (!this.canSee(b, uid)) throw new HttpError(404, { message: "Board not found or not accessible by user" });
    return b;
  }
  private card(id: unknown, uid: number): FakeCard {
    const c = this.cards.get(Number(id));
    if (!c || !this.canSee(this.boardOfCard(c), uid)) throw new HttpError(404, { message: "Card not found" });
    return c;
  }

  private cardJson(c: FakeCard): Json {
    return {
      id: c.id,
      list_id: c.listId,
      title: c.title,
      description: c.description,
      position: c.position,
      start_datetime: c.start,
      end_datetime: c.end,
      reminder_minutes: c.reminder,
      priority_id: c.priorityId,
      complexity: c.complexity,
      members: c.memberIds.map((id) => {
        const u = this.users.get(id);
        return { id, username: u?.username ?? null, email: u?.email ?? null };
      }),
      labels: c.labelIds.map((id) => ({ id, title: this.labels.get(id)?.title ?? "" })),
      checklist: { total: c.checklist.length, done: c.checklist.filter((i) => i.done).length },
    };
  }

  private isDone(c: FakeCard): boolean {
    return DONE_LIST.test(this.lists.get(c.listId)?.title ?? "") || /^archiv/i.test(this.lists.get(c.listId)?.title ?? "");
  }

  private route(method: string, url: URL, body: unknown, uid: number): [number, unknown] {
    const p = url.pathname;
    const q = url.searchParams;
    let m: RegExpMatchArray | null;
    const b = (body ?? {}) as Json;

    if (method === "GET") {
      // getBoard
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)$/))) {
        const x = this.board(m[1], uid);
        return [200, { board: { id: x.id, title: x.title, owner_id: x.ownerId, encrypted: x.encrypted }, access: x.ownerId === uid ? "owner" : "member" }];
      }
      // listLists
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/lists$/))) {
        const x = this.board(m[1], uid);
        return [200, { lists: this.listsOf(x.id).map((l) => ({ id: l.id, board_id: l.boardId, title: l.title, position: l.position })) }];
      }
      // listListCards (repli de listBoardCards)
      if (p === "/api/mcp/cards") {
        const l = this.lists.get(Number(q.get("list_id")));
        if (!l) throw new HttpError(404, { message: "List not found" });
        this.board(l.boardId, uid);
        return [200, { cards: this.cardsOf(l.id).map((c) => this.cardJson(c)) }];
      }
      // getTask
      if ((m = p.match(/^\/api\/mcp\/tasks\/(\d+)$/))) return [200, { task: this.cardJson(this.card(m[1], uid)) }];
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/labels$/))) {
        const x = this.board(m[1], uid);
        return [200, { labels: [...this.labels.values()].filter((l) => l.boardId === x.id).map((l) => ({ id: l.id, title: l.title, color: l.color })) }];
      }
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/priorities$/)) && this.options.prioritiesRoute) {
        const x = this.board(m[1], uid);
        return [200, { priorities: [...this.priorities.values()].filter((l) => l.boardId === x.id).map((l) => ({ id: l.id, title: l.title })) }];
      }
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/members$/))) {
        const x = this.board(m[1], uid);
        return [
          200,
          {
            members: [x.ownerId, ...x.memberIds].map((id) => {
              const u = this.users.get(id);
              return { id, username: u?.username ?? null, email: u?.email ?? null, role: id === x.ownerId ? "owner" : "member" };
            }),
          },
        ];
      }
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/tasks$/)) && this.options.tasksRoute) {
        const x = this.board(m[1], uid);
        const all = this.listsOf(x.id).flatMap((l) => this.cardsOf(l.id));
        const limit = Math.min(Number(q.get("limit") ?? 50), 200);
        const offset = Number(q.get("cursor") ?? 0);
        const page = all.slice(offset, offset + limit);
        return [
          200,
          {
            tasks: page.map((c) => ({
              id: c.id,
              title: c.title,
              list_id: c.listId,
              position: c.position,
              assignee_ids: c.memberIds,
              label_ids: c.labelIds,
              priority_id: c.priorityId,
              complexity: c.complexity,
              start_datetime: c.start,
              end_datetime: c.end,
              reminder_minutes: c.reminder,
              checklist: { total: c.checklist.length, done: c.checklist.filter((i) => i.done).length },
              done: this.isDone(c),
            })),
            next_cursor: offset + page.length < all.length ? String(offset + page.length) : null,
            total: all.length,
          },
        ];
      }
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/workload$/)) && this.options.workloadRoute) {
        const x = this.board(m[1], uid);
        const horizon = Number(q.get("horizon_days") ?? 7);
        const now = Date.parse("2026-12-10T09:00:00Z");
        const open = this.listsOf(x.id).flatMap((l) => this.cardsOf(l.id)).filter((c) => !this.isDone(c));
        const stats = (cs: FakeCard[]) => ({
          open_cards: cs.length,
          due_soon: cs.filter((c) => c.end && Date.parse(c.end) >= now && Date.parse(c.end) <= now + horizon * 864e5).length,
          overdue: cs.filter((c) => c.end && Date.parse(c.end) < now).length,
        });
        const boardCardIds = new Set(this.listsOf(x.id).flatMap((l) => this.cardsOf(l.id)).map((c) => c.id));
        return [
          200,
          {
            horizon_days: horizon,
            chrono_period_days: 30,
            members: [x.ownerId, ...x.memberIds].map((id) => {
              const entries = this.chrono.filter((e) => e.userId === id && boardCardIds.has(e.cardId));
              return {
                user_id: id,
                ...stats(open.filter((c) => c.memberIds.includes(id))),
                tracked_seconds: entries.reduce((n, e) => n + e.seconds, 0),
                ...(this.options.workloadLeaksDetail ? { entries: entries.map((e) => ({ card_id: e.cardId, seconds: e.seconds })) } : {}),
              };
            }),
            unassigned: stats(open.filter((c) => c.memberIds.length === 0)),
          },
        ];
      }
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/rules$/))) {
        const x = this.board(m[1], uid);
        return [200, { rules: this.rules.filter((r) => r.boardId === x.id), canEdit: x.ownerId === uid }];
      }
      if (p === "/api/mcp/rules/catalog") return [200, RULES_CATALOG_SNAPSHOT];
    }

    if (method === "POST" && p === "/api/lists") {
      const x = this.board(b.board_id, uid);
      const l = this.addList(x.id, typeof b.title === "string" ? b.title : "");
      return [201, { list: { id: l.id, board_id: l.boardId, title: l.title, position: l.position } }];
    }
    if (method === "POST" && p === "/api/cards") {
      const l = this.lists.get(Number(b.list_id));
      if (!l) throw new HttpError(404, { message: "List not found" });
      this.board(l.boardId, uid);
      const c = this.addCard(l.id, typeof b.title === "string" ? b.title : "", {
        description: typeof b.description === "string" ? b.description : "",
        start: (b.start_datetime as string | null | undefined) ?? null,
        end: (b.end_datetime as string | null | undefined) ?? null,
        reminder: (b.reminder_minutes as number | null | undefined) ?? null,
      });
      return [201, { card: this.cardJson(c) }];
    }
    if (method === "POST" && p === "/api/cards/bulk") return [200, this.bulk(b, uid)];
    if (method === "PUT" && (m = p.match(/^\/api\/cards\/(\d+)$/))) {
      const c = this.card(m[1], uid);
      if (typeof b.title === "string") c.title = b.title;
      if (typeof b.position === "number") this.place(c, c.listId, b.position);
      return [200, { card: this.cardJson(c) }];
    }
    throw new HttpError(404, { message: "Not found" });
  }

  /** Retire la carte de sa liste puis l'insère à `index` de `listId` ; positions contiguës. */
  private place(c: FakeCard, listId: number, index: number): void {
    const from = this.cardsOf(c.listId).filter((x) => x.id !== c.id);
    from.forEach((x, i) => (x.position = i));
    c.listId = listId;
    const to = this.cardsOf(listId).filter((x) => x.id !== c.id);
    const at = Math.max(0, Math.min(index, to.length));
    to.splice(at, 0, c);
    to.forEach((x, i) => (x.position = i));
  }

  /** `POST /api/cards/bulk` : une transaction, cartes traitées dans l'ordre de `card_ids`. */
  private bulk(b: Json, uid: number): Json {
    const ids = Array.isArray(b.card_ids) ? b.card_ids.map(Number) : [];
    const ops = (Array.isArray(b.operations) ? b.operations : []) as Json[];
    if (ids.length < 1 || ids.length > 200) throw new HttpError(400, { code: "INVALID_CARD_IDS", field: "card_ids" });
    if (ops.length < 1 || ops.length > 20) throw new HttpError(400, { code: "INVALID_OPERATIONS", field: "operations" });
    if (ops.some((o) => o.type === "delete") && ops.length > 1) throw new HttpError(400, { code: "DELETE_ALONE", field: "operations" });
    const cards = ids.map((id) => this.cards.get(id));
    const missing = ids.filter((id, i) => {
      const c = cards[i];
      return !c || !this.canSee(this.boardOfCard(c), uid);
    });
    if (missing.length) throw new HttpError(404, { message: "Cards not found", missing });
    const boards = new Set(cards.map((c) => this.boardOfCard(c as FakeCard).id));
    if (boards.size !== 1) throw new HttpError(404, { message: "Cards not on the same board", missing: ids });
    const board = this.boards.get([...boards][0] as number) as FakeBoard;
    const saved = structuredClone([...this.cards.entries()]);
    try {
      for (const c of cards as FakeCard[]) for (const op of ops) this.applyOp(c, op, board);
    } catch (e) {
      this.cards.clear();
      for (const [k, v] of saved) this.cards.set(k, v);
      throw e;
    }
    return { results: ops.map((o) => ({ type: o.type, affected: ids.length })) };
  }

  private applyOp(c: FakeCard, op: Json, board: FakeBoard): void {
    const bad = (field: string) => new HttpError(400, { code: "INVALID_OPERATION", field });
    const members = new Set([board.ownerId, ...board.memberIds]);
    const labelOk = (id: number) => this.labels.get(id)?.boardId === board.id;
    const numIds = (v: unknown) => (Array.isArray(v) ? v.map(Number) : []);
    switch (op.type) {
      case "move": {
        const l = this.lists.get(Number(op.list_id));
        if (!l || l.boardId !== board.id) throw bad("list_id");
        this.place(c, l.id, op.placement === "top" ? 0 : Number.MAX_SAFE_INTEGER);
        return;
      }
      case "assign":
        for (const id of numIds(op.user_ids)) {
          if (!members.has(id)) throw bad("user_ids");
          if (!c.memberIds.includes(id)) c.memberIds.push(id);
        }
        return;
      case "unassign":
        c.memberIds = c.memberIds.filter((id) => !numIds(op.user_ids).includes(id));
        return;
      case "labels.add":
        for (const id of numIds(op.label_ids)) {
          if (!labelOk(id)) throw bad("label_ids");
          if (!c.labelIds.includes(id)) c.labelIds.push(id);
        }
        return;
      case "labels.remove":
        c.labelIds = c.labelIds.filter((id) => !numIds(op.label_ids).includes(id));
        return;
      case "labels.set":
        if (!numIds(op.label_ids).every(labelOk)) throw bad("label_ids");
        c.labelIds = numIds(op.label_ids);
        return;
      case "priority.set":
        if (op.priority_id !== null && this.priorities.get(Number(op.priority_id))?.boardId !== board.id) throw bad("priority_id");
        c.priorityId = op.priority_id === null ? null : Number(op.priority_id);
        return;
      case "complexity.set":
        if (op.complexity !== null && (typeof op.complexity !== "string" || !COMPLEXITIES.includes(op.complexity))) throw bad("complexity");
        c.complexity = (op.complexity) ?? null;
        return;
      case "dates.set":
        if ("start_datetime" in op) c.start = (op.start_datetime as string | null) ?? null;
        if ("end_datetime" in op) c.end = (op.end_datetime as string | null) ?? null;
        if ("reminder_minutes" in op) c.reminder = (op.reminder_minutes as number | null) ?? null;
        return;
      case "title.prefix":
        if (!c.title.startsWith(String(op.text))) c.title = String(op.text) + c.title;
        return;
      case "title.suffix":
        if (!c.title.endsWith(String(op.text))) c.title += String(op.text);
        return;
      case "title.replace":
        c.title = c.title.split(String(op.search)).join(String(op.replace));
        return;
      case "description.set":
        c.description = typeof op.description === "string" ? op.description : "";
        return;
      case "checklist.addItem":
        c.checklist.push({ title: String(op.text), done: false });
        return;
      case "delete": {
        const list = c.listId;
        this.cards.delete(c.id);
        this.cardsOf(list).forEach((x, i) => (x.position = i));
        return;
      }
      default:
        throw bad("type");
    }
  }
}

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}
