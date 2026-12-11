/** Cartes dont le titre contient la requête. */
export function searchCards(cards, query) {
  return cards.filter((card) => card.title.includes(query));
}
