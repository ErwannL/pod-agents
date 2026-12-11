/**
 * Plan d'annulation, calculé **au moment de la proposition** à partir de l'état avant.
 *
 * Il rétablit des valeurs absolues (et non des deltas) : le rejouer est sans danger même si
 * l'aller s'est arrêté en cours de route (une étape non appliquée laisse la carte dans son état
 * avant, que l'annulation réécrit à l'identique). Les références de cartes créées qui n'ont pas
 * été résolues sont simplement ignorées (`resolveStep(..., { skipUnresolved: true })`).
 *
 * Rétablis : liste et position exacte, responsables, étiquettes, priorité, complexité, dates,
 * titre. Non rétablis (signalés dans la vue de plan) : éléments de checklist ajoutés, cartes
 * créées (archivées, pas supprimées), liste d'archives créée, effets des règles du board.
 */
import type { CardState } from "../board-data.ts";
import { LIMITS } from "../limits.ts";
import { WRITE_ROUTES } from "../routes.ts";
import { ARCHIVE_LIST_REF, groupBulk, groupMoves } from "./compile.ts";
import { applyChange, sameInstant } from "./simulate.ts";
import type { BulkOperation, CompiledStep, IdOrRef, IrreversiblePart, PlanContext, PlanRow, UndoPlan } from "./types.ts";

/** Ce que l'annulation ne peut pas garantir, quel que soit le plan. */
export const UNDO_CAVEATS = [
  /** Les règles du board (#407) déclenchées par l'aller ne sont pas défaites. */
  "board_rules_not_reverted",
  /** Une modification faite entre-temps sur les mêmes champs est écrasée par l'annulation. */
  "concurrent_changes_overwritten",
] as const;

const sameSet = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x) => b.includes(x));
const minus = (a: readonly number[], b: readonly number[]) => a.filter((x) => !b.includes(x));

/** Opérations bulk qui ramènent `after` à `before` (hors liste, position et titre). */
export function restoreOperations(before: CardState, after: CardState): BulkOperation[] {
  const ops: BulkOperation[] = [];
  if (!sameSet(before.assigneeIds, after.assigneeIds)) {
    const added = minus(after.assigneeIds, before.assigneeIds);
    const removed = minus(before.assigneeIds, after.assigneeIds);
    if (added.length) ops.push({ type: "unassign", user_ids: added });
    if (removed.length) ops.push({ type: "assign", user_ids: removed });
  }
  if (!sameSet(before.labelIds, after.labelIds)) ops.push({ type: "labels.set", label_ids: [...before.labelIds] });
  if (before.priorityId !== after.priorityId) ops.push({ type: "priority.set", priority_id: before.priorityId });
  if (before.complexity !== after.complexity) ops.push({ type: "complexity.set", complexity: before.complexity });
  const dates: { type: "dates.set"; start_datetime?: string | null; end_datetime?: string | null; reminder_minutes?: number | null } = { type: "dates.set" };
  if (!sameInstant(before.startAt, after.startAt)) dates.start_datetime = before.startAt;
  if (!sameInstant(before.dueAt, after.dueAt)) dates.end_datetime = before.dueAt;
  if (before.reminderMinutes !== after.reminderMinutes) dates.reminder_minutes = before.reminderMinutes;
  if (Object.keys(dates).length > 1) ops.push(dates);
  return ops;
}

export function buildUndo(rows: readonly PlanRow[], ctx: PlanContext): UndoPlan {
  const steps: CompiledStep[] = [];
  const irreversible: IrreversiblePart[] = [];
  const beforeOf = (cardId: number): CardState => {
    const b = ctx.before[String(cardId)];
    if (!b) throw new Error(`État avant manquant pour la carte ${cardId}`);
    return b;
  };

  // Liste d'archives : existante, ou la référence `archive-list`. Sans liste existante, l'annulation
  // déclare elle aussi sa création sous la MÊME référence : le front saute une création de liste
  // dont la référence est déjà résolue (créée par l'aller), et la crée sinon (cases d'archivage
  // décochées). Une sélection de lignes reste ainsi un simple filtre des étapes (`selectRows`).
  const forwardCreatesArchive = !ctx.archiveList && rows.some((r) => r.action === "archive");
  const creations = rows.filter((r): r is Extract<PlanRow, { action: "create" }> => r.action === "create");
  const archiveTarget: IdOrRef = ctx.archiveList ? ctx.archiveList.id : { ref: ARCHIVE_LIST_REF };
  if (creations.length > 0 && !ctx.archiveList) {
    steps.push({
      kind: "create_list",
      ref: ARCHIVE_LIST_REF,
      rows: creations.map((r) => r.index),
      request: { method: "POST", path: WRITE_ROUTES.createList, body: { title: ctx.archiveListTitle, board_id: ctx.boardId } },
    });
  }
  if (forwardCreatesArchive) {
    // Sur CHAQUE ligne d'archivage : la liste créée reste quelle que soit la sélection de lignes.
    for (const r of rows) {
      if (r.action === "archive") {
        irreversible.push({ row: r.index, what: "archive_list_created", detail: `La liste « ${ctx.archiveListTitle} » créée par le plan reste en place.` });
      }
    }
  }

  const attrEntries: { target: IdOrRef; operations: BulkOperation[]; row: number }[] = [];
  const moveEntries: { target: IdOrRef; list: IdOrRef; placement: "top" | "bottom"; row: number }[] = [];
  const puts: { cardId: number; listId: number; position: number | undefined; title: string | undefined; row: number }[] = [];

  for (const row of rows) {
    if (row.action === "create") {
      moveEntries.push({ target: { ref: row.ref }, list: archiveTarget, placement: "top", row: row.index });
      irreversible.push({ row: row.index, what: "created_card_archived", detail: `La carte « ${row.title} » est archivée, pas supprimée.` });
      continue;
    }
    const before = beforeOf(row.cardId);
    if (row.action === "archive") {
      moveEntries.push({ target: row.cardId, list: before.listId, placement: "bottom", row: row.index });
      puts.push({ cardId: row.cardId, listId: before.listId, position: before.position, title: undefined, row: row.index });
      continue;
    }
    const after = row.changes.reduce(applyChange, before);
    attrEntries.push({ target: row.cardId, operations: restoreOperations(before, after), row: row.index });
    const moved = row.changes.some((c) => c.type === "move");
    if (moved) moveEntries.push({ target: row.cardId, list: before.listId, placement: "bottom", row: row.index });
    const titleChanged = after.title !== before.title;
    if (moved || titleChanged) {
      puts.push({ cardId: row.cardId, listId: before.listId, position: moved ? before.position : undefined, title: titleChanged ? before.title : undefined, row: row.index });
    }
    const items = row.changes.filter((c) => c.type === "checklist.addItem").length;
    if (items > 0) {
      irreversible.push({ row: row.index, what: "checklist_items", detail: `${items} élément(s) de checklist ajouté(s) restent sur la carte.` });
    }
  }

  steps.push(...groupBulk(attrEntries), ...groupMoves(moveEntries));

  // Positions exactes : liste par liste, par position croissante (insertion stable), puis les titres seuls.
  puts.sort((a, b) => {
    const pa = a.position === undefined ? 1 : 0;
    const pb = b.position === undefined ? 1 : 0;
    return pa - pb || a.listId - b.listId || (a.position ?? 0) - (b.position ?? 0);
  });
  for (const p of puts) {
    const body: { position?: number; title?: string } = {};
    if (p.position !== undefined) body.position = p.position;
    if (p.title !== undefined) body.title = p.title;
    steps.push({ kind: "update_card", rows: [p.row], request: { method: "PUT", path: WRITE_ROUTES.updateCard(p.cardId), body } });
  }

  return { windowSeconds: LIMITS.undoWindowSeconds, steps, irreversible, caveats: [...UNDO_CAVEATS] };
}
