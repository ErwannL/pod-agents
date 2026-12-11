import { isOverdue } from "./dates.js";

/** Nombre de cartes par liste. */
export function countByList(cards) {
  const counts = {};
  for (const card of cards) counts[card.list] = (counts[card.list] ?? 0) + 1;
  return counts;
}

/** Cartes en retard et non terminées. */
export function overdueCount(cards, now = new Date()) {
  return cards.filter((card) => !card.done && isOverdue(card, now)).length;
}
