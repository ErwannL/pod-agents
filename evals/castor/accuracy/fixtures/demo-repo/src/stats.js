/** Nombre de cartes par liste. */
export function countByList(cards) {
  const counts = {};
  for (const card of cards) counts[card.list] = (counts[card.list] ?? 0) + 1;
  return counts;
}
