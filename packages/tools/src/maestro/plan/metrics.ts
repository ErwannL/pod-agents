/**
 * Chiffrage d'un plan : charge par membre et santé du board, avant et après.
 *
 * Les compteurs sont **additifs carte par carte**. Comme une carte n'apparaît que dans une
 * ligne, chaque ligne porte son delta, et l'après d'une sélection partielle (cases décochées)
 * se calcule sans relire le board : après = avant + Σ deltas des lignes cochées.
 */
import { isClosed, isDueSoon, isOverdue, type CardState, type ListInfo } from "../board-data.js";
import type { MetricsVector } from "./types.js";

type MutableMember = { openCards: number; overdue: number; dueSoon: number };
type MutableVector = {
  board: { openCards: number; overdue: number; dueSoon: number; unassigned: number; noDueDate: number };
  members: Record<string, MutableMember>;
};

export function emptyMetrics(memberIds: readonly number[] = []): MetricsVector {
  const members: Record<string, MutableMember> = {};
  for (const id of memberIds) members[String(id)] = { openCards: 0, overdue: 0, dueSoon: 0 };
  return { board: { openCards: 0, overdue: 0, dueSoon: 0, unassigned: 0, noDueDate: 0 }, members };
}

/** Contribution d'une carte (+1 ou -1 selon `sign`), mutée dans `acc`. */
function contribute(acc: MutableVector, card: CardState, lists: readonly ListInfo[], now: Date, horizonDays: number, sign: 1 | -1): void {
  if (isClosed(card, lists)) return;
  const late = isOverdue(card, now);
  const soon = isDueSoon(card, now, horizonDays);
  acc.board.openCards += sign;
  if (late) acc.board.overdue += sign;
  if (soon) acc.board.dueSoon += sign;
  if (card.assigneeIds.length === 0) acc.board.unassigned += sign;
  if (card.dueAt === null) acc.board.noDueDate += sign;
  for (const id of card.assigneeIds) {
    const m = (acc.members[String(id)] ??= { openCards: 0, overdue: 0, dueSoon: 0 });
    m.openCards += sign;
    if (late) m.overdue += sign;
    if (soon) m.dueSoon += sign;
  }
}

function clone(v: MetricsVector): MutableVector {
  return {
    board: { ...v.board },
    members: Object.fromEntries(Object.entries(v.members).map(([k, m]) => [k, { ...m }])),
  };
}

export function boardMetrics(
  cards: readonly CardState[],
  lists: readonly ListInfo[],
  memberIds: readonly number[],
  now: Date,
  horizonDays: number,
): MetricsVector {
  const acc = clone(emptyMetrics(memberIds));
  for (const c of cards) contribute(acc, c, lists, now, horizonDays, 1);
  return acc;
}

/** Delta d'une ligne : contribution après − contribution avant. */
export function rowDelta(
  before: CardState | null,
  after: CardState,
  lists: readonly ListInfo[],
  now: Date,
  horizonDays: number,
): MetricsVector {
  const acc = clone(emptyMetrics());
  if (before) contribute(acc, before, lists, now, horizonDays, -1);
  contribute(acc, after, lists, now, horizonDays, 1);
  // On ne garde que les membres touchés, pour que le delta reste petit.
  for (const [k, m] of Object.entries(acc.members)) {
    if (m.openCards === 0 && m.overdue === 0 && m.dueSoon === 0) delete acc.members[k];
  }
  return acc;
}

export function addMetrics(base: MetricsVector, ...deltas: readonly MetricsVector[]): MetricsVector {
  const acc = clone(base);
  for (const d of deltas) {
    acc.board.openCards += d.board.openCards;
    acc.board.overdue += d.board.overdue;
    acc.board.dueSoon += d.board.dueSoon;
    acc.board.unassigned += d.board.unassigned;
    acc.board.noDueDate += d.board.noDueDate;
    for (const [k, m] of Object.entries(d.members)) {
      const t = (acc.members[k] ??= { openCards: 0, overdue: 0, dueSoon: 0 });
      t.openCards += m.openCards;
      t.overdue += m.overdue;
      t.dueSoon += m.dueSoon;
    }
  }
  return acc;
}
