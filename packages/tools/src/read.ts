// Outils partagés en LECTURE (niveau `read`). Aucun n'écrit, aucun ne reçoit d'identifiant
// d'utilisateur : l'identité est celle du jeton `pod`, portée par le lecteur Orqea.
// Les routes appelées sont toutes dans `ORQEA_ROUTES` (@pod/core) ; voir leur état et la route publique
// équivalente (`GET /api`) dans le catalogue.

import { z } from "zod";
import {
  asList,
  bool,
  boardRows,
  id,
  isEncrypted,
  isRecord,
  isoDate,
  normalizeActivity,
  normalizeBoard,
  normalizeLabel,
  normalizeList,
  normalizeNotification,
  normalizePriority,
  normalizeTask,
  normalizeTaskDetail,
  pick,
  str,
  taskRows,
  type Raw,
  type TaskOut,
} from "./normalize.ts";
import { ToolError, defineTool, type ToolContext } from "./registry.ts";

const boardId = z.number().int().positive().describe("Identifiant du board (donné par list_boards).");
const taskId = z.number().int().positive().describe("Identifiant de la carte (donné par les autres outils).");
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date au format AAAA-MM-JJ")
  .describe("Date au format AAAA-MM-JJ.");

const ENCRYPTED_NOTE = (n: number) =>
  n === 0 ? undefined : n === 1 ? "1 board chiffré n'est pas consulté." : `${n} boards chiffrés ne sont pas consultés.`;

/** Nombre de boards chiffrés écartés : ceux marqués dans les lignes, ou le compte donné par Orqea. */
function encryptedCount(body: unknown, rows: Raw[], boardKey: (r: Raw) => unknown): number {
  const ids = new Set(rows.filter(isEncrypted).map((r, i) => String(boardKey(r) ?? `row-${i}`)));
  const reported = isRecord(body)
    ? Number(
        pick(body, "excludedEncryptedBoards", "excluded_encrypted_boards", "encryptedExcluded", "encrypted_excluded", "excludedEncrypted", "excluded_encrypted") ??
          0,
      )
    : 0;
  return Math.max(ids.size, Number.isFinite(reported) ? reported : 0);
}

function notFoundMessage(locale: string): string {
  return locale === "en" ? "Not found (or not accessible to you)." : "Introuvable (ou inaccessible pour vous).";
}

/** Refuse le contenu d'un board chiffré (SEC-13) : aucune donnée n'en sort, aucune phrase de passe demandée. */
function assertNotEncrypted(body: unknown, locale: string): void {
  const board = isRecord(body) && isRecord(body.board) ? body.board : null;
  if ((isRecord(body) && isEncrypted(body)) || (board && isEncrypted(board))) {
    throw new ToolError(
      "encrypted_board",
      locale === "en"
        ? "This board is encrypted: its content is never read by the assistant."
        : "Ce board est chiffré : son contenu n'est jamais consulté par l'assistant.",
      "denied",
    );
  }
}

function dayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function endOfWeek(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const weekday = (d.getUTCDay() + 6) % 7; // lundi = 0
  return addDays(day, 6 - weekday);
}

type DueFilter = "any" | "overdue" | "today" | "this_week" | "next_7_days" | "no_due_date";

function matchesDue(task: TaskOut, due: DueFilter, tc: ToolContext): boolean {
  if (due === "any") return true;
  if (due === "no_due_date") return task.dueAt === null;
  if (task.dueAt === null) return false;
  const today = dayKey(tc.now, tc.user.timeZone);
  const day = dayKey(new Date(task.dueAt), tc.user.timeZone);
  switch (due) {
    case "overdue":
      return new Date(task.dueAt).getTime() < tc.now.getTime() && !task.completed;
    case "today":
      return day === today;
    case "this_week":
      return day >= today && day <= endOfWeek(today);
    case "next_7_days":
      return day >= today && day <= addDays(today, 7);
  }
}

function byDueDate(a: TaskOut, b: TaskOut): number {
  if (a.dueAt === b.dueAt) return 0;
  if (a.dueAt === null) return 1;
  if (b.dueAt === null) return -1;
  return a.dueAt < b.dueAt ? -1 : 1;
}

/** Défense : si Orqea expose les ids des responsables, la carte doit être assignée au porteur du jeton. */
function assignedToMe(raw: Raw, userId: string): boolean {
  const ids = pick(raw, "assignee_ids", "assigneeIds", "member_ids", "memberIds");
  if (Array.isArray(ids)) return ids.map(String).includes(userId);
  const people = pick(raw, "assignees", "members");
  if (Array.isArray(people) && people.length > 0 && people.every((p) => isRecord(p) && pick(p, "id") !== undefined)) {
    return people.some((p) => String(pick(p as Raw, "id")) === userId);
  }
  return true;
}

// ── list_my_tasks ────────────────────────────────────────────────────────────────────────────

export const listMyTasks = defineTool({
  name: "list_my_tasks",
  level: "read",
  activity: { fr: "consulte vos tâches…", en: "is checking your tasks…" },
  description:
    "Liste les cartes ASSIGNÉES à l'utilisateur, sur ses boards. À appeler pour « mes tâches », « qu'est-ce que j'ai en retard », " +
    "« par quoi je commence », « mes échéances de la semaine ». Filtres optionnels : statut, échéance, board. " +
    "Chaque carte a un champ `url` à citer comme lien.",
  input: z.strictObject({
    status: z.enum(["open", "completed", "all"]).default("open").describe("open (par défaut) = non terminées."),
    due: z
      .enum(["any", "overdue", "today", "this_week", "next_7_days", "no_due_date"])
      .default("any")
      .describe("Filtre d'échéance, calculé dans le fuseau de l'utilisateur."),
    boardId: boardId.optional(),
  }),
  async handler(input, tc) {
    const body = await tc.orqea.get("listMyTasks", { board_id: input.boardId });
    const rows = taskRows(body, "tasks", "cards");
    const excluded = encryptedCount(body, rows, (r) => pick(r, "board_id", "boardId", "board.id"));
    const tasks = rows
      .filter((r) => !isEncrypted(r) && assignedToMe(r, tc.user.id))
      .map((r) => normalizeTask(r, tc.links))
      .filter((t): t is TaskOut => t !== null && !t.archived)
      .filter((t) => (input.boardId === undefined ? true : String(t.boardId) === String(input.boardId)))
      .filter((t) => (input.status === "all" ? true : input.status === "completed" ? t.completed : !t.completed))
      .filter((t) => matchesDue(t, input.due, tc))
      .sort(byDueDate);
    return { tasks, count: tasks.length, excludedEncryptedBoards: excluded, note: ENCRYPTED_NOTE(excluded) };
  },
});

// ── list_board_tasks ─────────────────────────────────────────────────────────────────────────

export const listBoardTasks = defineTool({
  name: "list_board_tasks",
  level: "read",
  activity: { fr: "consulte les cartes du board…", en: "is checking the board's cards…" },
  description:
    "Cartes d'UN board que l'utilisateur voit (owner ou membre), quel que soit le responsable. À appeler pour « résume le board X », " +
    "« où en est le projet X », ou pour situer les cartes d'une liste. `totals` et `countsByList` portent sur TOUTES les cartes " +
    "du board (avant filtre et pagination) ; `tasks` est filtré par `status`, `due` et `listId`, 50 au plus, chacune avec son `url`.",
  input: z.strictObject({
    boardId,
    status: z.enum(["open", "completed", "all"]).default("open").describe("open (par défaut) = non terminées."),
    due: z
      .enum(["any", "overdue", "today", "this_week", "next_7_days", "no_due_date"])
      .default("any")
      .describe("Filtre d'échéance, calculé dans le fuseau de l'utilisateur."),
    listId: z.number().int().positive().optional().describe("Ne garder que les cartes de cette liste (id donné par list_lists)."),
  }),
  async handler(input, tc) {
    // `board_id` toujours présent avec `all=true` : jamais les cartes de tous les boards d'un coup.
    const body = await tc.orqea.get("listBoardTasks", { board_id: input.boardId, all: true });
    assertNotEncrypted(body, tc.user.locale);
    const rows = taskRows(body, "tasks", "cards");
    // Une seule ligne d'un board chiffré suffit : ce board l'est, rien n'en sort (SEC-13).
    if (rows.some(isEncrypted)) assertNotEncrypted({ encrypted: true }, tc.user.locale);
    const all = rows
      .map((r) => ({ raw: r, task: normalizeTask(r, tc.links) }))
      .filter((x): x is { raw: Raw; task: TaskOut } => x.task !== null && !x.task.archived)
      .filter((x) => String(x.task.boardId ?? input.boardId) === String(input.boardId));
    const totals = {
      total: all.length,
      open: all.filter((x) => !x.task.completed).length,
      completed: all.filter((x) => x.task.completed).length,
      overdue: all.filter((x) => matchesDue(x.task, "overdue", tc)).length,
      noDueDate: all.filter((x) => !x.task.completed && x.task.dueAt === null).length,
    };
    const countsByList: Record<string, { open: number; completed: number }> = {};
    for (const { task } of all) {
      const key = task.list ?? "—";
      const entry = (countsByList[key] ??= { open: 0, completed: 0 });
      if (task.completed) entry.completed++;
      else entry.open++;
    }
    const tasks = all
      .filter((x) => (input.listId === undefined ? true : String(pick(x.raw, "list_id", "listId", "list.id")) === String(input.listId)))
      .map((x) => x.task)
      .filter((t) => (input.status === "all" ? true : input.status === "completed" ? t.completed : !t.completed))
      .filter((t) => matchesDue(t, input.due, tc))
      .sort(byDueDate);
    return { boardId: input.boardId, totals, countsByList, tasks, count: tasks.length };
  },
});

// ── get_task ─────────────────────────────────────────────────────────────────────────────────

export const getTask = defineTool({
  name: "get_task",
  level: "read",
  activity: { fr: "lit la carte…", en: "is reading the card…" },
  description:
    "Détail d'UNE carte accessible : description, checklist, étiquettes, commentaires, échéance, liste, lien. " +
    "À appeler quand l'utilisateur parle d'une carte précise. Renvoie `not_found` si la carte n'existe pas ou n'est pas accessible.",
  input: z.strictObject({ taskId }),
  async handler(input, tc) {
    const body = await tc.orqea.get("getTask", { taskId: input.taskId });
    const raw = isRecord(body) && isRecord(body.task) ? body.task : isRecord(body) && isRecord(body.card) ? body.card : body;
    const task = normalizeTaskDetail(body, tc.links);
    // Sous délégation (SEC-14), une carte hors des boards délégués n'existe pas (SEC-05) : vérifié avant
    // tout le reste, board chiffré compris, et rien de la carte ne sort.
    if (tc.delegation !== null && (task === null || task.boardId === null || !tc.delegation.boardIds.includes(String(task.boardId)))) {
      throw new ToolError("not_found", notFoundMessage(tc.user.locale), "not_found");
    }
    assertNotEncrypted(body, tc.user.locale);
    assertNotEncrypted(raw, tc.user.locale);
    if (!task) throw new ToolError("not_found", "Introuvable.", "not_found");
    return { task };
  },
});

// ── search_tasks ─────────────────────────────────────────────────────────────────────────────

export const searchTasks = defineTool({
  name: "search_tasks",
  level: "read",
  activity: { fr: "recherche dans vos cartes…", en: "is searching your cards…" },
  description:
    "Recherche texte dans les cartes que l'utilisateur peut voir (titre, description). À appeler pour « où est la tâche sur… », " +
    "ou pour retrouver une carte citée par son nom avant get_task. `boardId` limite la recherche à un board.",
  input: z.strictObject({
    query: z.string().trim().min(2).max(200).describe("Mots recherchés."),
    boardId: boardId.optional(),
  }),
  async handler(input, tc) {
    const body = await tc.orqea.get("searchTasks", { q: input.query, board_id: input.boardId, limit: 50 });
    const rows = taskRows(body, "tasks", "cards", "results");
    const excluded = encryptedCount(body, rows, (r) => pick(r, "board_id", "boardId", "board.id"));
    const tasks = rows
      .filter((r) => !isEncrypted(r))
      .map((r) => normalizeTask(r, tc.links))
      .filter((t): t is TaskOut => t !== null)
      .filter((t) => (input.boardId === undefined ? true : String(t.boardId) === String(input.boardId)));
    return { tasks, count: tasks.length, excludedEncryptedBoards: excluded, note: ENCRYPTED_NOTE(excluded) };
  },
});

// ── list_boards ──────────────────────────────────────────────────────────────────────────────

export const listBoards = defineTool({
  name: "list_boards",
  level: "read",
  activity: { fr: "consulte vos boards…", en: "is checking your boards…" },
  description:
    "Liste les boards dont l'utilisateur est propriétaire ou membre (id, titre, lien), et le nombre de boards chiffrés " +
    "non consultés. À appeler pour trouver l'id d'un board cité par son nom.",
  input: z.strictObject({}),
  async handler(_input, tc) {
    const body = await tc.orqea.get("listBoards");
    const rows = boardRows(body);
    const excluded = encryptedCount(body, rows, (r) => pick(r, "id", "board_id"));
    const boards = rows
      .filter((r) => !isEncrypted(r) && !bool(pick(r, "archived", "is_archived")))
      .map((r) => normalizeBoard(r, tc.links))
      .filter((b) => b !== null);
    return { boards, count: boards.length, excludedEncryptedBoards: excluded, note: ENCRYPTED_NOTE(excluded) };
  },
});

// ── list_lists / list_labels / list_priorities ───────────────────────────────────────────────

export const listLists = defineTool({
  name: "list_lists",
  level: "read",
  activity: { fr: "consulte les listes du board…", en: "is checking the board's lists…" },
  description: "Listes (colonnes) d'un board, dans l'ordre, avec leurs ids. Utile pour résumer un board ou situer une carte.",
  input: z.strictObject({ boardId }),
  async handler(input, tc) {
    const body = await tc.orqea.get("listLists", { boardId: input.boardId });
    assertNotEncrypted(body, tc.user.locale);
    const lists = asList(body, "lists", "columns")
      .filter((r) => !bool(pick(r, "archived", "is_archived")))
      .map(normalizeList)
      .filter((l) => l !== null);
    return { boardId: input.boardId, lists, count: lists.length };
  },
});

export const listLabels = defineTool({
  name: "list_labels",
  level: "read",
  activity: { fr: "consulte les étiquettes…", en: "is checking the labels…" },
  description: "Étiquettes d'un board (id, titre, couleur).",
  input: z.strictObject({ boardId }),
  async handler(input, tc) {
    const body = await tc.orqea.get("listLabels", { boardId: input.boardId });
    assertNotEncrypted(body, tc.user.locale);
    const labels = asList(body, "labels").map(normalizeLabel).filter((l) => l !== null);
    return { boardId: input.boardId, labels, count: labels.length };
  },
});

export const listPriorities = defineTool({
  name: "list_priorities",
  level: "read",
  activity: { fr: "consulte les priorités…", en: "is checking the priorities…" },
  description: "Niveaux de priorité d'un board, du plus haut au plus bas (id, titre, position). Utile pour prioriser.",
  input: z.strictObject({ boardId }),
  async handler(input, tc) {
    const body = await tc.orqea.get("listPriorities", { boardId: input.boardId });
    assertNotEncrypted(body, tc.user.locale);
    const priorities = asList(body, "priorities")
      .map(normalizePriority)
      .filter((p) => p !== null)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return { boardId: input.boardId, priorities, count: priorities.length };
  },
});

// ── list_activity ────────────────────────────────────────────────────────────────────────────

const MAX_ACTIVITY_DAYS = 92;

export const listActivity = defineTool({
  name: "list_activity",
  level: "read",
  activity: { fr: "consulte l'activité du board…", en: "is checking the board's activity…" },
  description:
    "Activité récente d'un board sous forme de FAITS typés (carte créée, déplacée, terminée, commentaire ajouté…), avec la date, " +
    "la carte et son lien. Période par défaut : les 7 derniers jours. À appeler pour « qu'est-ce qui a bougé cette semaine ». " +
    "`countsByType` donne les totaux de la période.",
  input: z.strictObject({
    boardId,
    since: isoDay.optional().describe("Début de période (AAAA-MM-JJ), inclus. Par défaut : il y a 7 jours."),
    until: isoDay.optional().describe("Fin de période (AAAA-MM-JJ), incluse. Par défaut : aujourd'hui."),
  }),
  async handler(input, tc) {
    const today = dayKey(tc.now, tc.user.timeZone);
    const until = input.until ?? today;
    const since = input.since ?? addDays(until, -7);
    if (since > until) throw new ToolError("invalid_period", "La date de début est après la date de fin.", "invalid_input");
    if (addDays(since, MAX_ACTIVITY_DAYS) < until) {
      throw new ToolError("invalid_period", `Période trop longue (${MAX_ACTIVITY_DAYS} jours au plus).`, "invalid_input");
    }
    const body = await tc.orqea.get("listActivity", { boardId: input.boardId, since, until, limit: 500 });
    assertNotEncrypted(body, tc.user.locale);
    const events = asList(body, "activities", "activity", "events")
      .filter((r) => !isEncrypted(r))
      .map((r) => normalizeActivity(r, input.boardId, tc.links))
      .filter((e) => {
        if (!e.at) return true;
        const day = dayKey(new Date(e.at), tc.user.timeZone);
        return day >= since && day <= until;
      })
      .sort((a, b) => ((a.at ?? "") < (b.at ?? "") ? 1 : -1));
    const countsByType: Record<string, number> = {};
    for (const e of events) countsByType[e.type] = (countsByType[e.type] ?? 0) + 1;
    return { boardId: input.boardId, since, until, total: events.length, countsByType, events };
  },
});

// ── list_notifications ───────────────────────────────────────────────────────────────────────

export const listNotifications = defineTool({
  name: "list_notifications",
  level: "read",
  activity: { fr: "consulte vos notifications…", en: "is checking your notifications…" },
  description:
    "Notifications de l'utilisateur, des plus récentes aux plus anciennes. À appeler pour « qu'est-ce que j'ai raté depuis hier ». " +
    "`since` (AAAA-MM-JJ) ne garde que celles reçues depuis ce jour ; `unreadOnly` seulement les non lues.",
  input: z.strictObject({
    since: isoDay.optional(),
    unreadOnly: z.boolean().default(false),
  }),
  async handler(input, tc) {
    const body = await tc.orqea.get("listNotifications", { limit: 100 });
    const rows = asList(body, "notifications");
    const hidden = rows.filter(isEncrypted).length;
    const notifications = rows
      .filter((r) => !isEncrypted(r))
      .map((r) => normalizeNotification(r, tc.links))
      .filter((n) => n !== null)
      .filter((n) => (input.unreadOnly ? !n.read : true))
      .filter((n) => (input.since && n.at ? dayKey(new Date(n.at), tc.user.timeZone) >= input.since : true))
      .sort((a, b) => ((a.at ?? "") < (b.at ?? "") ? 1 : -1));
    return {
      notifications,
      count: notifications.length,
      unread: notifications.filter((n) => !n.read).length,
      hiddenFromEncryptedBoards: hidden,
    };
  },
});

// ── get_timer ────────────────────────────────────────────────────────────────────────────────

export const getTimer = defineTool({
  name: "get_timer",
  level: "read",
  activity: { fr: "consulte votre Chrono…", en: "is checking your time tracker…" },
  description:
    "Minuteur Chrono en cours de l'utilisateur et, avec `taskId`, le temps qu'IL a passé sur cette carte. " +
    "Ne donne jamais le temps d'une autre personne (Chrono ne montre à chacun que son propre temps).",
  input: z.strictObject({ taskId: taskId.optional() }),
  async handler(input, tc) {
    const body = await tc.orqea.get("getTimer", { task_id: input.taskId });
    // Carte d'un board chiffré : même son temps n'est pas consulté (SEC-13).
    if (input.taskId !== undefined) assertNotEncrypted(body, tc.user.locale);
    const root = isRecord(body) ? body : {};
    const mine = (r: Raw) => {
      const owner = pick(r, "user_id", "userId", "user.id");
      return owner === undefined || String(owner) === tc.user.id;
    };
    const runningRaw = pick(root, "running", "timer", "current");
    let running = null;
    if (isRecord(runningRaw) && mine(runningRaw) && !isEncrypted(runningRaw)) {
      const startedAt = isoDate(pick(runningRaw, "started_at", "startedAt", "start"));
      const rTask = id(pick(runningRaw, "card_id", "cardId", "task_id", "taskId"));
      const rBoard = id(pick(runningRaw, "board_id", "boardId"));
      running = {
        taskId: rTask,
        taskTitle: str(pick(runningRaw, "card_title", "cardTitle", "task_title", "title")),
        startedAt,
        elapsedMinutes: startedAt ? Math.max(0, Math.round((tc.now.getTime() - new Date(startedAt).getTime()) / 60_000)) : null,
        url: rTask !== null ? tc.links.cardUrl(rBoard, rTask) : null,
      };
    }
    let task = undefined;
    if (input.taskId !== undefined) {
      const entries = asList(pick(root, "entries", "sessions")).filter(mine);
      const fromEntries = entries
        .filter((e) => String(pick(e, "card_id", "cardId", "task_id", "taskId") ?? input.taskId) === String(input.taskId))
        .reduce((sum, e) => sum + Number(pick(e, "seconds", "duration_seconds", "durationSeconds") ?? 0), 0);
      const reported = Number(pick(root, "total_seconds", "totalSeconds", "my_total_seconds") ?? Number.NaN);
      const seconds = entries.length > 0 ? fromEntries : Number.isFinite(reported) ? reported : 0;
      task = { taskId: input.taskId, totalMinutes: Math.round(seconds / 60) };
    }
    return { running, task, note: "Seul le temps de l'utilisateur lui-même est visible." };
  },
});

/** Tous les outils partagés en lecture. */
export const READ_TOOLS = [
  listMyTasks,
  listBoardTasks,
  getTask,
  searchTasks,
  listBoards,
  listLists,
  listLabels,
  listPriorities,
  listActivity,
  listNotifications,
  getTimer,
] as const;
