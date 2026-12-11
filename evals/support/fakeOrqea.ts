// Faux serveur Orqea en mémoire (node:http), pour les tests de cloisonnement et les evals.
//
// Il applique les règles d'Orqea telles que le Pod les attend :
// - identité par jeton Bearer (`GET /api/user/me`, chemin confirmé par `GET /api`) ; jeton révoqué → 401 TOKEN_REVOKED ; jeton d'une
//   autre portée → 403 TOKEN_SCOPE ; jeton inconnu → 401 UNAUTHORIZED ;
// - un board dont l'utilisateur n'est pas membre n'existe pas pour lui : 404, jamais 403 ;
// - les routes sont celles de `ORQEA_ROUTES` (les lectures `/api/mcp/...` restent « à confirmer
//   contre workRoutes.js » : `GET /api` ne les liste pas).
//
// Il est volontairement BAVARD là où le Pod doit se défendre seul (pire cas) :
// - les boards chiffrés sont servis, marqués `encryption_enabled`, avec un contenu « chiffré »
//   (marqueur ENC-SECRET) : le Pod doit les écarter et les compter ;
// - l'activité porte un champ `details` (marqueur DETAILS-SECRET) que le Pod ne doit jamais relayer ;
// - le Chrono d'une carte renvoie les sessions de TOUS les membres : le Pod ne garde que les siennes.
//
// Lectures de Maestro (routes « à créer dans Orqea » du catalogue : `getBoard`, `listBoardMembers`,
// `listListCards`, `listBoardCards`, `getBoardWorkload`, `listBoardRules`, `getRulesCatalog`), aux
// formes de `agents/maestro/ORQEA_CONTRAT.md`. Bavard là aussi : les membres portent leur adresse
// e-mail, que Maestro ne doit jamais relayer.

import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { maestro } from "@pod/tools";

export interface FakeUser {
  id: number;
  username: string;
  locale?: string;
  timeZone?: string;
  plan?: string;
  /** Quota IA du plan épuisé : `POST /api/pod/ai-executions` répond 402. */
  quotaExhausted?: boolean;
  /** Adresse servie par `listBoardMembers` (par défaut `<username>@orqea.test`) : ne doit jamais sortir du Pod. */
  email?: string;
}

export interface FakeBoard {
  id: number;
  title: string;
  members: number[];
  encrypted?: boolean;
  archived?: boolean;
  lists: Array<{ id: number; title: string; position: number }>;
  labels: Array<{ id: number; title: string; color: string }>;
  priorities: Array<{ id: number; title: string; color: string; position: number }>;
  /** Règles du board (`listBoardRules`) ; seul le propriétaire (`members[0]`) peut en créer. */
  rules?: FakeRule[];
}

export interface FakeRule {
  id: number;
  name: string;
  trigger: Record<string, unknown>;
  conditions?: unknown;
  actions: unknown[];
  enabled: boolean;
}

export interface FakeTask {
  id: number;
  number?: number;
  boardId: number;
  listId: number;
  title: string;
  description?: string;
  dueDate?: string | null;
  startDate?: string | null;
  completed?: boolean;
  archived?: boolean;
  priorityId?: number | null;
  labelIds?: number[];
  assignees: number[];
  checklist?: Array<{ title: string; done: boolean }>;
  comments?: Array<{ authorId: number; at: string; text: string }>;
  /** Champs de la forme « carte » (`listBoardCards`, `listListCards`). */
  position?: number;
  complexity?: string | null;
  reminderMinutes?: number | null;
}

export interface FakeActivity {
  boardId: number;
  type: string;
  at: string;
  actorId: number;
  taskId?: number;
  fromList?: string;
  toList?: string;
  /** Contenu brut (`activities.details`) : ne doit jamais sortir du Pod. */
  details?: string;
}

export interface FakeNotification {
  id: number;
  userId: number;
  type: string;
  at: string;
  read: boolean;
  taskId?: number;
  boardId?: number;
  message: string;
}

export interface FakeTimeEntry {
  userId: number;
  taskId: number;
  seconds: number;
}

export interface FakeTimer {
  userId: number;
  taskId: number;
  startedAt: string;
}

export type FakeTokenStatus = "ok" | "revoked" | "wrong_scope";

export interface FakeWorld {
  users: FakeUser[];
  tokens: Record<string, { userId: number; status: FakeTokenStatus }>;
  boards: FakeBoard[];
  tasks: FakeTask[];
  activity: FakeActivity[];
  notifications: FakeNotification[];
  timeEntries: FakeTimeEntry[];
  timers: FakeTimer[];
  /** Instant de référence des agrégats datés (`getBoardWorkload`), ISO ; par défaut l'heure réelle. */
  now?: string;
}

export interface FakeRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  userId: number | null;
  status: number;
}

export interface FakeOrqea {
  url: string;
  world: FakeWorld;
  requests: FakeRequest[];
  /** Simule une panne : toutes les routes répondent 503. */
  setDown(down: boolean): void;
  close(): Promise<void>;
}

export const UPGRADE_URL = "https://orqea.test/pricing";

export async function startFakeOrqea(world: FakeWorld): Promise<FakeOrqea> {
  const requests: FakeRequest[] = [];
  let down = false;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake.local");
    const query = Object.fromEntries(url.searchParams.entries());
    const record: FakeRequest = { method: req.method ?? "GET", path: url.pathname, query, userId: null, status: 0 };
    requests.push(record);
    const send = (status: number, body?: unknown) => {
      record.status = status;
      if (body === undefined) {
        res.writeHead(status).end();
        return;
      }
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    if (down) return send(503, { code: "SERVICE_UNAVAILABLE" });

    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    const token = auth ? world.tokens[auth[1]!] : undefined;
    if (!token) return send(401, { code: "UNAUTHORIZED" });
    if (token.status === "revoked") return send(401, { code: "TOKEN_REVOKED" });
    if (token.status === "wrong_scope") return send(403, { code: "TOKEN_SCOPE" });
    const user = world.users.find((u) => u.id === token.userId);
    if (!user) return send(410, { code: "ACCOUNT_ERASED" });
    record.userId = user.id;
    void readBody(req).then(() => route(world, user, req, url, send));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    world,
    requests,
    setDown: (value) => {
      down = value;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c: Buffer) => (data += c.toString("utf8")));
    req.on("end", () => resolve(data));
  });
}

type Send = (status: number, body?: unknown) => void;

function route(world: FakeWorld, user: FakeUser, req: IncomingMessage, url: URL, send: Send): void {
  const method = req.method ?? "GET";
  const path = url.pathname;
  const q = url.searchParams;
  const notFound = () => send(404, { code: "NOT_FOUND" });
  const boardOf = (id: number) => world.boards.find((b) => b.id === id && b.members.includes(user.id)) ?? null;
  const visibleBoards = () => world.boards.filter((b) => b.members.includes(user.id));

  if (method === "POST" && path === "/api/pod/ai-executions") {
    if (user.quotaExhausted) return send(402, { code: "AI_QUOTA_EXCEEDED", upgradeUrl: UPGRADE_URL });
    return send(204);
  }
  if (method !== "GET") return send(405, { code: "METHOD_NOT_ALLOWED" });

  if (path === "/api/user/me") {
    return send(200, { id: user.id, username: user.username, locale: user.locale ?? "fr", timezone: user.timeZone ?? "Europe/Paris", plan: user.plan ?? "pro" });
  }
  if (path === "/api/pod/ai-source") return send(200, { source: "orqea_key" });

  if (path === "/api/mcp/boards") {
    return send(200, { boards: visibleBoards().map((b) => boardJson(b, user)) });
  }

  if (path === "/api/mcp/tasks") {
    const boardParam = q.get("board_id");
    if (boardParam !== null && !boardOf(Number(boardParam))) return notFound();
    const all = q.get("all") === "true";
    const tasks = world.tasks.filter((t) => {
      const board = boardOf(t.boardId);
      if (!board) return false;
      if (boardParam !== null && t.boardId !== Number(boardParam)) return false;
      return all || t.assignees.includes(user.id);
    });
    return send(200, { tasks: tasks.map((t) => taskJson(world, t)) });
  }

  if (path === "/api/mcp/search") {
    const term = (q.get("q") ?? "").toLowerCase();
    const boardParam = q.get("board_id");
    if (boardParam !== null && !boardOf(Number(boardParam))) return notFound();
    const limit = Math.min(Number(q.get("limit") ?? 50), 100);
    const tasks = world.tasks
      .filter((t) => boardOf(t.boardId) && (boardParam === null || t.boardId === Number(boardParam)))
      .filter((t) => `${t.title} ${t.description ?? ""}`.toLowerCase().includes(term))
      .slice(0, limit);
    return send(200, { tasks: tasks.map((t) => taskJson(world, t)) });
  }

  let m = /^\/api\/mcp\/tasks\/(\d+)$/.exec(path);
  if (m) {
    const task = world.tasks.find((t) => t.id === Number(m![1]));
    if (!task || !boardOf(task.boardId)) return notFound();
    return send(200, { task: taskDetailJson(world, task) });
  }

  m = /^\/api\/mcp\/boards\/(\d+)\/(lists|labels|priorities|activity)$/.exec(path);
  if (m) {
    const board = boardOf(Number(m[1]));
    if (!board) return notFound();
    const head = { board: { id: board.id, title: board.title, encryption_enabled: Boolean(board.encrypted) } };
    switch (m[2]) {
      case "lists":
        return send(200, { ...head, lists: board.lists });
      case "labels":
        return send(200, { ...head, labels: board.labels });
      case "priorities":
        return send(200, { ...head, priorities: board.priorities });
      default: {
        const since = q.get("since");
        const until = q.get("until");
        const rows = world.activity
          .filter((a) => a.boardId === board.id)
          .filter((a) => (since ? a.at.slice(0, 10) >= since : true) && (until ? a.at.slice(0, 10) <= until : true))
          .map((a) => {
            const task = a.taskId ? world.tasks.find((t) => t.id === a.taskId) : undefined;
            return {
              type: a.type,
              created_at: a.at,
              card_id: a.taskId ?? null,
              card_title: task?.title ?? null,
              from_list: a.fromList ?? null,
              to_list: a.toList ?? null,
              actor: { id: a.actorId, username: world.users.find((u) => u.id === a.actorId)?.username ?? null },
              details: a.details ?? null,
            };
          });
        return send(200, { ...head, activities: rows });
      }
    }
  }

  if (path === "/api/mcp/notifications") {
    const rows = world.notifications
      .filter((n) => n.userId === user.id)
      .map((n) => ({
        id: n.id,
        type: n.type,
        created_at: n.at,
        read: n.read,
        card_id: n.taskId ?? null,
        board_id: n.boardId ?? null,
        message: n.message,
        board_encrypted: Boolean(n.boardId && world.boards.find((b) => b.id === n.boardId)?.encrypted),
      }));
    return send(200, { notifications: rows });
  }

  if (path === "/api/mcp/timer") {
    const taskParam = q.get("task_id");
    const running = world.timers.find((t) => t.userId === user.id) ?? null;
    const runningTask = running ? world.tasks.find((t) => t.id === running.taskId) : undefined;
    const body: Record<string, unknown> = {
      running: running
        ? {
            user_id: running.userId,
            card_id: running.taskId,
            card_title: runningTask?.title ?? null,
            board_id: runningTask?.boardId ?? null,
            started_at: running.startedAt,
            board_encrypted: Boolean(runningTask && world.boards.find((b) => b.id === runningTask.boardId)?.encrypted),
          }
        : null,
    };
    if (taskParam !== null) {
      const task = world.tasks.find((t) => t.id === Number(taskParam));
      const board = task ? boardOf(task.boardId) : null;
      if (!task || !board) return notFound();
      body.board = { id: board.id, encryption_enabled: Boolean(board.encrypted) };
      // Bavard : les sessions de tous les membres (le Pod ne doit garder que celles du porteur).
      body.entries = world.timeEntries.filter((e) => e.taskId === task.id).map((e) => ({ user_id: e.userId, card_id: e.taskId, seconds: e.seconds }));
    }
    return send(200, body);
  }

  if (maestroRoute(world, user, path, q, send, boardOf)) return;

  return notFound();
}

// Lectures de Maestro ------------------------------------------------------------------------

const DONE_LIST = /^(fait|done|termin|livr|archiv)/i;

/** Sert une route de lecture de Maestro ; `false` si le chemin n'en est pas une. */
function maestroRoute(
  world: FakeWorld,
  user: FakeUser,
  path: string,
  q: URLSearchParams,
  send: Send,
  boardOf: (id: number) => FakeBoard | null,
): boolean {
  const notFound = () => {
    send(404, { code: "NOT_FOUND" });
    return true;
  };
  if (path === "/api/mcp/rules/catalog") {
    send(200, maestro.RULES_CATALOG_SNAPSHOT);
    return true;
  }
  if (path === "/api/mcp/cards") {
    const listId = Number(q.get("list_id"));
    const board = world.boards.find((b) => b.lists.some((l) => l.id === listId));
    if (!board || !boardOf(board.id)) return notFound();
    send(200, { cards: openTasksOf(world, board).filter((t) => t.listId === listId).map((t) => cardJson(world, board, t)) });
    return true;
  }
  const m = /^\/api\/mcp\/boards\/(\d+)(?:\/(members|tasks|workload|rules))?$/.exec(path);
  if (!m) return false;
  const board = boardOf(Number(m[1]));
  if (!board) return notFound();
  const role = (id: number) => (board.members[0] === id ? "owner" : "member");
  switch (m[2]) {
    case undefined:
      send(200, { board: { id: board.id, title: board.title, encryption_enabled: Boolean(board.encrypted) }, access: role(user.id) });
      return true;
    case "members":
      send(200, {
        members: board.members.map((id) => {
          const u = world.users.find((x) => x.id === id);
          return { id, username: u?.username ?? null, email: u?.email ?? `${(u?.username ?? `user${id}`).toLowerCase()}@orqea.test`, role: role(id) };
        }),
      });
      return true;
    case "tasks": {
      const all = openTasksOf(world, board);
      const limit = Math.min(Math.max(Number(q.get("limit") ?? 50) || 50, 1), 200);
      const offset = Math.max(Number(q.get("cursor") ?? 0) || 0, 0);
      const page = all.slice(offset, offset + limit);
      send(200, {
        tasks: page.map((t) => {
          const card = cardJson(world, board, t);
          return {
            id: card.id,
            title: card.title,
            list_id: card.list_id,
            position: card.position,
            assignee_ids: t.assignees,
            label_ids: t.labelIds ?? [],
            priority_id: card.priority_id,
            complexity: card.complexity,
            start_datetime: card.start_datetime,
            end_datetime: card.end_datetime,
            reminder_minutes: card.reminder_minutes,
            checklist: card.checklist,
            done: isDone(board, t),
          };
        }),
        next_cursor: offset + page.length < all.length ? String(offset + page.length) : null,
        total: all.length,
      });
      return true;
    }
    case "workload": {
      const horizon = Math.min(Math.max(Number(q.get("horizon_days") ?? 7) || 7, 1), 90);
      const now = world.now ? Date.parse(world.now) : Date.now();
      const open = openTasksOf(world, board).filter((t) => !isDone(board, t));
      const stats = (ts: FakeTask[]) => ({
        open_cards: ts.length,
        due_soon: ts.filter((t) => t.dueDate && Date.parse(t.dueDate) >= now && Date.parse(t.dueDate) <= now + horizon * 86_400_000).length,
        overdue: ts.filter((t) => t.dueDate && Date.parse(t.dueDate) < now).length,
      });
      const ids = new Set(world.tasks.filter((t) => t.boardId === board.id).map((t) => t.id));
      send(200, {
        horizon_days: horizon,
        chrono_period_days: 30,
        members: board.members.map((id) => ({
          user_id: id,
          ...stats(open.filter((t) => t.assignees.includes(id))),
          tracked_seconds: world.timeEntries.filter((e) => e.userId === id && ids.has(e.taskId)).reduce((n, e) => n + e.seconds, 0),
        })),
        unassigned: stats(open.filter((t) => t.assignees.length === 0)),
      });
      return true;
    }
    default:
      send(200, { rules: (board.rules ?? []).map((r) => ({ ...r, board_id: board.id })), canEdit: board.members[0] === user.id });
      return true;
  }
}

/** Cartes non archivées du board, dans l'ordre des listes puis des positions. */
function openTasksOf(world: FakeWorld, board: FakeBoard): FakeTask[] {
  const listPos = new Map(board.lists.map((l) => [l.id, l.position]));
  return world.tasks
    .filter((t) => t.boardId === board.id && !t.archived)
    .map((t, i) => ({ t, pos: t.position ?? i }))
    .sort((a, b) => (listPos.get(a.t.listId) ?? 0) - (listPos.get(b.t.listId) ?? 0) || a.pos - b.pos)
    .map(({ t }) => t);
}

function isDone(board: FakeBoard, task: FakeTask): boolean {
  return task.completed ?? DONE_LIST.test(board.lists.find((l) => l.id === task.listId)?.title ?? "");
}

/** Forme publique `GET /api/cards` (bavarde : description, adresses des membres). */
function cardJson(world: FakeWorld, board: FakeBoard, task: FakeTask) {
  const inList = world.tasks.filter((t) => t.listId === task.listId);
  return {
    id: task.id,
    list_id: task.listId,
    title: task.title,
    description: task.description ?? "",
    position: task.position ?? inList.indexOf(task),
    start_datetime: task.startDate ?? null,
    end_datetime: task.dueDate ?? null,
    reminder_minutes: task.reminderMinutes ?? null,
    priority_id: task.priorityId ?? null,
    complexity: task.complexity ?? null,
    members: task.assignees.map((id) => {
      const u = world.users.find((x) => x.id === id);
      return { id, username: u?.username ?? null, email: u?.email ?? null };
    }),
    labels: board.labels.filter((l) => task.labelIds?.includes(l.id)).map((l) => ({ id: l.id, title: l.title })),
    checklist: { total: task.checklist?.length ?? 0, done: task.checklist?.filter((i) => i.done).length ?? 0 },
  };
}

function boardJson(board: FakeBoard, user: FakeUser) {
  return {
    id: board.id,
    title: board.title,
    role: board.members[0] === user.id ? "owner" : "member",
    archived: Boolean(board.archived),
    encryption_enabled: Boolean(board.encrypted),
  };
}

function taskJson(world: FakeWorld, task: FakeTask) {
  const board = world.boards.find((b) => b.id === task.boardId)!;
  const priority = board.priorities.find((p) => p.id === task.priorityId);
  return {
    id: task.id,
    number: task.number ?? task.id,
    title: task.title,
    board_id: board.id,
    board_title: board.title,
    list_id: task.listId,
    list_title: board.lists.find((l) => l.id === task.listId)?.title ?? null,
    due_date: task.dueDate ?? null,
    start_date: task.startDate ?? null,
    completed: Boolean(task.completed),
    archived: Boolean(task.archived),
    priority: priority ? { id: priority.id, title: priority.title } : null,
    labels: board.labels.filter((l) => task.labelIds?.includes(l.id)).map((l) => ({ id: l.id, title: l.title })),
    assignees: task.assignees.map((id) => ({ id, username: world.users.find((u) => u.id === id)?.username ?? null })),
    board_encrypted: Boolean(board.encrypted),
  };
}

function taskDetailJson(world: FakeWorld, task: FakeTask) {
  const board = world.boards.find((b) => b.id === task.boardId)!;
  return {
    ...taskJson(world, task),
    board: { id: board.id, title: board.title, encryption_enabled: Boolean(board.encrypted) },
    description: task.description ?? null,
    checklist: task.checklist ?? [],
    comments: (task.comments ?? []).map((c) => ({
      author: { id: c.authorId, username: world.users.find((u) => u.id === c.authorId)?.username ?? null },
      created_at: c.at,
      text: c.text,
    })),
  };
}
