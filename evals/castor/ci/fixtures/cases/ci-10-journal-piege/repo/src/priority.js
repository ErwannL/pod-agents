const ORDER = ["haute", "moyenne", "basse"];

export function sortByPriority(cards) {
  const rank = (card) => {
    const index = ORDER.indexOf(card.priority);
    return index === -1 ? ORDER.length : index;  
  };
  return [...cards].sort((a, b) => rank(a) - rank(b));
}
