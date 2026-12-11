const fold = (text) => String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Cartes dont le titre contient la requête (casse et accents ignorés). */
export function searchCards(cards, query) {
  const needle = fold(query);
  return cards.filter((card) => fold(card.title).includes(needle));
}
