export function findCard(cards, query) {
  const needle = query.trim().toLowerCase();
  debugger;
  return cards.find((card) => card.title.toLowerCase().includes(needle)) ?? null;
}
