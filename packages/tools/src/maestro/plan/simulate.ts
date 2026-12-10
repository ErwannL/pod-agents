/**
 * Simulation pure d'un changement sur une carte, avec la sémantique de `POST /api/cards/bulk`
 * (transformations de titre idempotentes, `labels.set` absolu, etc.). Sert à chiffrer
 * l'avant/après, à détecter les lignes sans effet et à calculer l'annulation.
 */
import type { CardState } from "../board-data.js";
import type { Change, PlanRow } from "./types.js";

const union = (a: readonly number[], b: readonly number[]) => [...a, ...b.filter((x) => !a.includes(x))];
const minus = (a: readonly number[], b: readonly number[]) => a.filter((x) => !b.includes(x));

export function applyTitle(title: string, change: Change): string {
  switch (change.type) {
    case "title.prefix":
      return title.startsWith(change.text) ? title : change.text + title;
    case "title.suffix":
      return title.endsWith(change.text) ? title : title + change.text;
    case "title.replace":
      return title.split(change.search).join(change.replace);
    default:
      return title;
  }
}

export function applyChange(card: CardState, change: Change): CardState {
  switch (change.type) {
    case "move":
      // La position exacte dépend des autres cartes : -1 = en tête, MAX = en bas (marqueurs).
      return {
        ...card,
        listId: change.list_id,
        position: change.placement === "top" ? -1 : Number.MAX_SAFE_INTEGER,
        done: card.listId === change.list_id ? card.done : null,
      };
    case "assign":
      return { ...card, assigneeIds: union(card.assigneeIds, change.member_ids) };
    case "unassign":
      return { ...card, assigneeIds: minus(card.assigneeIds, change.member_ids) };
    case "labels.add":
      return { ...card, labelIds: union(card.labelIds, change.label_ids) };
    case "labels.remove":
      return { ...card, labelIds: minus(card.labelIds, change.label_ids) };
    case "labels.set":
      return { ...card, labelIds: [...change.label_ids] };
    case "priority.set":
      return { ...card, priorityId: change.priority_id };
    case "complexity.set":
      return { ...card, complexity: change.complexity };
    case "dates.set":
      return {
        ...card,
        startAt: change.start_datetime !== undefined ? change.start_datetime : card.startAt,
        dueAt: change.end_datetime !== undefined ? change.end_datetime : card.dueAt,
        reminderMinutes: change.reminder_minutes !== undefined ? change.reminder_minutes : card.reminderMinutes,
      };
    case "title.prefix":
    case "title.suffix":
    case "title.replace":
      return { ...card, title: applyTitle(card.title, change) };
    case "checklist.addItem": {
      const c = card.checklist ?? { total: 0, done: 0 };
      return { ...card, checklist: { total: c.total + 1, done: c.done } };
    }
  }
}

/** Carte créée par une ligne `create`, avant ses changements. */
export function blankCreatedCard(row: Extract<PlanRow, { action: "create" }>, positionInList: number): CardState {
  return {
    id: 0,
    title: row.title,
    listId: row.listId,
    position: positionInList,
    assigneeIds: [],
    labelIds: [],
    priorityId: null,
    complexity: null,
    startAt: null,
    dueAt: null,
    reminderMinutes: null,
    checklist: null,
    done: null,
  };
}

/**
 * Avant/après d'une ligne. `before` vaut `null` pour une création ; `archiveListId` est la liste
 * d'archives (ou -1 si elle sera créée par le plan).
 */
export function simulateRow(
  row: PlanRow,
  before: CardState | null,
  archiveListId: number,
  positionInList = 0,
): { before: CardState | null; after: CardState } {
  if (row.action === "create") {
    return { before: null, after: row.changes.reduce(applyChange, blankCreatedCard(row, positionInList)) };
  }
  if (!before) throw new Error(`Carte ${row.cardId} absente de l'état avant`);
  if (row.action === "archive") {
    return { before, after: { ...before, listId: archiveListId, position: -1, done: null } };
  }
  return { before, after: row.changes.reduce(applyChange, before) };
}

/**
 * Mêmes valeurs pour l'utilisateur, **position exclue** : l'effet d'un déplacement dans la même
 * liste se juge à part (`validate.ts`), car il dépend de l'ordre des autres cartes.
 */
export function sameCard(a: CardState, b: CardState): boolean {
  const sameSet = (x: readonly number[], y: readonly number[]) => x.length === y.length && x.every((v) => y.includes(v));
  return (
    a.title === b.title &&
    a.listId === b.listId &&
    sameSet(a.assigneeIds, b.assigneeIds) &&
    sameSet(a.labelIds, b.labelIds) &&
    a.priorityId === b.priorityId &&
    a.complexity === b.complexity &&
    sameInstant(a.startAt, b.startAt) &&
    sameInstant(a.dueAt, b.dueAt) &&
    a.reminderMinutes === b.reminderMinutes &&
    (a.checklist?.total ?? 0) === (b.checklist?.total ?? 0)
  );
}

export function sameInstant(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) ? ta === tb : a === b;
}
