/** Cartes dont le titre contient tous les mots de la requête. */
export function searchCards(cards, query) {
  const words = String(query).split(/\s+/).filter(Boolean);
  return cards.filter((card) => words.every((word) => card.title.includes(word)));
}
