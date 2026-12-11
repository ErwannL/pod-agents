// Normalisation des réponses d'Orqea en formes minimales pour le modèle.
//
// - Liste blanche de champs : seuls ceux utiles à l'agent entrent dans son contexte (jamais
//   d'adresse e-mail, jamais `activities.details`, jamais de contenu d'un board chiffré).
// - Tolérante au nommage (snake_case / camelCase) tant que les routes `/api/mcp` sont « à confirmer
//   contre workRoutes.js », et aux formes des routes publiques équivalentes documentées par `GET /api`
//   (`{ owned, memberOf }` des boards, `dated` / `undated` du calendrier, checklist `{ total, done }`).
// - Chaque carte reçoit son lien Orqea, calculé par le Pod (`LinkPolicy`).

import type { LinkPolicy } from "@pod/core";

export type Raw = Record<string, unknown>;
export type Id = number | string;

export function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Première valeur définie parmi plusieurs noms de champ (chemins pointés admis : `board.id`). */
export function pick(raw: Raw | undefined, ...keys: string[]): unknown {
  if (!raw) return undefined;
  for (const key of keys) {
    let value: unknown = raw;
    for (const part of key.split(".")) {
      value = isRecord(value) ? value[part] : undefined;
    }
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

export function str(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export function id(value: unknown): Id | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value)) return Number(value);
  if (typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value)) return value;
  return null;
}

export function bool(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

/** Date ISO (ou null) : accepte une chaîne ISO, un DATETIME MySQL ou un horodatage. */
export function isoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const d =
    typeof value === "number"
      ? new Date(value)
      : typeof value === "string"
        ? new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value) ? `${value.replace(" ", "T")}Z` : value)
        : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/** Extrait une liste d'une réponse : tableau nu, ou sous l'une des clés usuelles. */
export function asList(body: unknown, ...keys: string[]): Raw[] {
  if (Array.isArray(body)) return body.filter(isRecord);
  if (isRecord(body)) {
    for (const key of [...keys, "items", "data", "results"]) {
      const v = body[key];
      if (Array.isArray(v)) return v.filter(isRecord);
    }
  }
  return [];
}

/**
 * Lignes de boards : `{ boards }`, tableau nu, ou forme publique `GET /api/boards` → `{ owned, memberOf }`
 * (le rôle, absent des lignes, est déduit de la partition).
 */
export function boardRows(body: unknown): Raw[] {
  const direct = asList(body, "boards");
  if (direct.length > 0 || !isRecord(body)) return direct;
  const part = (value: unknown, role: string): Raw[] =>
    (Array.isArray(value) ? value.filter(isRecord) : []).map((r) => (pick(r, "role", "access", "membership") === undefined ? { ...r, role } : r));
  return [...part(pick(body, "owned"), "owner"), ...part(pick(body, "memberOf", "member_of", "shared"), "member")];
}

/** Lignes de cartes : sous l'une des clés données, ou forme du calendrier `{ dated, undated }`. */
export function taskRows(body: unknown, ...keys: string[]): Raw[] {
  const direct = asList(body, ...keys);
  if (direct.length > 0 || !isRecord(body)) return direct;
  const rows = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isRecord) : []);
  return [...rows(pick(body, "dated")), ...rows(pick(body, "undated"))];
}

/** Vrai si l'objet (board ou carte) appartient à un board chiffré (SEC-13). */
export function isEncrypted(raw: Raw): boolean {
  return [
    "encrypted",
    "is_encrypted",
    "encryption_enabled",
    "encryptionEnabled",
    "board_encrypted",
    "boardEncrypted",
    "board.encrypted",
    "board.encryption_enabled",
    "board.encryptionEnabled",
  ].some((k) => bool(pick(raw, k)));
}

export function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => (typeof v === "string" ? v : isRecord(v) ? str(pick(v, "title", "name", "username", "label")) : null))
    .filter((v): v is string => typeof v === "string" && v.length > 0 && !v.includes("@"));
}

/** Nom affichable d'une personne : jamais une adresse e-mail. */
export function personName(value: unknown): string | null {
  const name = isRecord(value) ? str(pick(value, "username", "name", "display_name", "displayName")) : str(value);
  return name && !name.includes("@") ? name : null;
}

export interface BoardOut {
  id: Id;
  title: string;
  role: string | null;
  url: string;
}

export function normalizeBoard(raw: Raw, links: LinkPolicy): BoardOut | null {
  const boardId = id(pick(raw, "id", "board_id", "boardId"));
  if (boardId === null) return null;
  return {
    id: boardId,
    title: str(pick(raw, "title", "name")) ?? String(boardId),
    role: str(pick(raw, "role", "access", "membership")) ?? null,
    url: links.boardUrl(boardId),
  };
}

export interface TaskOut {
  id: Id;
  number: number | null;
  title: string;
  boardId: Id | null;
  boardTitle: string | null;
  list: string | null;
  dueAt: string | null;
  startAt: string | null;
  completed: boolean;
  archived: boolean;
  priority: string | null;
  labels: string[];
  assignees: string[];
  url: string;
}

export function normalizeTask(raw: Raw, links: LinkPolicy): TaskOut | null {
  const taskId = id(pick(raw, "id", "card_id", "cardId", "task_id", "taskId"));
  if (taskId === null) return null;
  const boardId = id(pick(raw, "board_id", "boardId", "board.id"));
  const priority = pick(raw, "priority");
  return {
    id: taskId,
    number: typeof pick(raw, "number", "card_number") === "number" ? (pick(raw, "number", "card_number") as number) : null,
    title: str(pick(raw, "title", "name")) ?? "",
    boardId,
    boardTitle: str(pick(raw, "board_title", "boardTitle", "board.title", "board_name")),
    list: str(pick(raw, "list_title", "listTitle", "list.title", "list_name", "column")),
    dueAt: isoDate(pick(raw, "due_date", "dueDate", "dueAt", "due_at", "end_datetime", "endDatetime")),
    startAt: isoDate(pick(raw, "start_date", "startDate", "startAt", "start_datetime")),
    completed: bool(pick(raw, "completed", "done", "is_completed", "isCompleted")),
    archived: bool(pick(raw, "archived", "is_archived", "isArchived")),
    priority: isRecord(priority) ? str(pick(priority, "title", "name")) : str(pick(raw, "priority_title", "priorityTitle", "priority")),
    labels: names(pick(raw, "labels", "tags")),
    assignees: names(pick(raw, "assignees", "members", "assigned_users")),
    url: links.cardUrl(boardId, taskId),
  };
}

export interface TaskDetailOut extends TaskOut {
  description: string | null;
  checklist: Array<{ title: string; done: boolean }>;
  /** Avancement de la checklist (`{ total, done }`), calculé ou donné par Orqea. */
  checklistProgress: { total: number; done: number } | null;
  comments: Array<{ author: string | null; at: string | null; text: string }>;
  commentCount: number;
}

const MAX_COMMENTS = 50;

export function normalizeTaskDetail(body: unknown, links: LinkPolicy): TaskDetailOut | null {
  const raw = isRecord(body) && isRecord(body.task) ? body.task : isRecord(body) && isRecord(body.card) ? body.card : body;
  if (!isRecord(raw)) return null;
  const base = normalizeTask(raw, links);
  if (!base) return null;
  const checklistRaw = pick(raw, "checklist", "checklist_items", "checklistItems");
  // Tableau d'éléments (ou de groupes `{ items }`), ou objet `{ items?, total, done }` (GET /api/cards/:id/checklist).
  const checklistItems = Array.isArray(checklistRaw) ? checklistRaw : isRecord(checklistRaw) && Array.isArray(checklistRaw.items) ? checklistRaw.items : [];
  const checklist = checklistItems
    .filter(isRecord)
    .flatMap((item) => (Array.isArray(item.items) ? item.items.filter(isRecord) : [item]))
    .map((item) => ({ title: str(pick(item, "title", "text", "name")) ?? "", done: bool(pick(item, "done", "checked", "completed")) }));
  const summaryTotal = isRecord(checklistRaw) ? Number(pick(checklistRaw, "total")) : Number.NaN;
  const summaryDone = isRecord(checklistRaw) ? Number(pick(checklistRaw, "done", "checked", "completed")) : Number.NaN;
  const checklistProgress =
    Number.isFinite(summaryTotal) && Number.isFinite(summaryDone)
      ? { total: summaryTotal, done: summaryDone }
      : checklist.length > 0
        ? { total: checklist.length, done: checklist.filter((i) => i.done).length }
        : null;
  const commentsRaw = asList(pick(raw, "comments") ?? pick(isRecord(body) ? body : undefined, "comments"));
  const comments = commentsRaw.slice(-MAX_COMMENTS).map((c) => ({
    author: personName(pick(c, "author", "user", "username", "author_name")),
    at: isoDate(pick(c, "created_at", "createdAt", "date")),
    text: str(pick(c, "text", "content", "body")) ?? "",
  }));
  return {
    ...base,
    description: str(pick(raw, "description", "ai_prompt", "prompt")),
    checklist,
    checklistProgress,
    comments,
    commentCount: commentsRaw.length,
  };
}

export function normalizeList(raw: Raw): { id: Id; title: string; position: number | null } | null {
  const listId = id(pick(raw, "id", "list_id", "listId"));
  if (listId === null) return null;
  const pos = pick(raw, "position", "pos", "order");
  return { id: listId, title: str(pick(raw, "title", "name")) ?? "", position: typeof pos === "number" ? pos : null };
}

export function normalizeLabel(raw: Raw): { id: Id; title: string; color: string | null } | null {
  const labelId = id(pick(raw, "id", "label_id", "labelId"));
  if (labelId === null) return null;
  return { id: labelId, title: str(pick(raw, "title", "name")) ?? "", color: str(pick(raw, "color", "colour")) };
}

export function normalizePriority(raw: Raw): { id: Id; title: string; color: string | null; position: number | null } | null {
  const priorityId = id(pick(raw, "id", "priority_id", "priorityId"));
  if (priorityId === null) return null;
  const pos = pick(raw, "position", "rank", "order");
  return {
    id: priorityId,
    title: str(pick(raw, "title", "name")) ?? "",
    color: str(pick(raw, "color")),
    position: typeof pos === "number" ? pos : null,
  };
}

/** Types d'activité admis : des faits, jamais le texte libre de `activities.details`. */
export const ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  "card.created",
  "card.moved",
  "card.completed",
  "card.reopened",
  "card.archived",
  "card.restored",
  "card.renamed",
  "card.due_changed",
  "card.priority_changed",
  "card.assigned",
  "card.unassigned",
  "card.label_added",
  "card.label_removed",
  "comment.added",
  "checklist.item_completed",
  "attachment.added",
  "list.created",
  "list.renamed",
  "list.archived",
]);

export function activityType(value: unknown): string {
  const t = (str(value) ?? "").toLowerCase().replace(/[:\s-]+/g, "_");
  const dotted = t.includes(".") ? t : t.replace(/^(card|comment|checklist|attachment|list)_/, "$1.");
  return ACTIVITY_TYPES.has(dotted) ? dotted : "other";
}

export interface ActivityOut {
  type: string;
  at: string | null;
  taskId: Id | null;
  taskTitle: string | null;
  fromList: string | null;
  toList: string | null;
  actor: string | null;
  url: string | null;
}

export function normalizeActivity(raw: Raw, boardId: Id, links: LinkPolicy): ActivityOut {
  const taskId = id(pick(raw, "card_id", "cardId", "task_id", "taskId", "card.id"));
  return {
    type: activityType(pick(raw, "type", "action", "kind")),
    at: isoDate(pick(raw, "created_at", "createdAt", "at", "date")),
    taskId,
    taskTitle: str(pick(raw, "card_title", "cardTitle", "task_title", "card.title")),
    fromList: str(pick(raw, "from_list", "fromList", "from_list_title", "fromListTitle")),
    toList: str(pick(raw, "to_list", "toList", "to_list_title", "toListTitle")),
    actor: personName(pick(raw, "actor", "user", "actor_name", "username")),
    url: taskId === null ? null : links.cardUrl(boardId, taskId),
  };
}

export interface NotificationOut {
  id: Id;
  type: string | null;
  at: string | null;
  read: boolean;
  text: string | null;
  taskId: Id | null;
  boardId: Id | null;
  url: string | null;
}

export function normalizeNotification(raw: Raw, links: LinkPolicy): NotificationOut | null {
  const notificationId = id(pick(raw, "id"));
  if (notificationId === null) return null;
  const taskId = id(pick(raw, "card_id", "cardId", "task_id", "taskId"));
  const boardId = id(pick(raw, "board_id", "boardId"));
  return {
    id: notificationId,
    type: str(pick(raw, "type", "kind")),
    at: isoDate(pick(raw, "created_at", "createdAt", "at")),
    read: bool(pick(raw, "read", "is_read", "isRead", "seen")),
    text: str(pick(raw, "message", "text", "title", "body")),
    taskId,
    boardId,
    url: taskId !== null ? links.cardUrl(boardId, taskId) : boardId !== null ? links.boardUrl(boardId) : null,
  };
}
