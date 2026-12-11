/** Nombre de cartes par liste. */
export function countByList(cards) {
  const counts = {};
  for (const card of cards) counts[card.list] = (counts[card.list] ?? 0) + 1;
  return counts;
}

/** Pourcentage entier de cartes terminées. */
export function completionRate(cards) {
  if (cards.length === 0) return 0;
  return Math.round((cards.filter((card) => card.done).length / cards.length) * 100);
}
