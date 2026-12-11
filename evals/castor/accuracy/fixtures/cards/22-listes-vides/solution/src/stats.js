/** Nombre de cartes par liste ; les listes données apparaissent même vides. */
export function countByList(cards, lists = []) {
  const counts = {};
  for (const list of lists) counts[list] = 0;
  for (const card of cards) counts[card.list] = (counts[card.list] ?? 0) + 1;
  return counts;
}
