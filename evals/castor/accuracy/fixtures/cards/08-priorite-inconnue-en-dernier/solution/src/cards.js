export const PRIORITIES = ["urgente", "haute", "normale", "basse"];

let lastId = 0;

export function createCard({ title, list = "À faire", priority = "normale", due = null, done = false } = {}) {
  if (!title) throw new Error("Le titre est obligatoire.");
  lastId += 1;
  return { id: lastId, title, list, priority, due, done };
}

/** Trie les cartes de la plus urgente à la moins urgente. */
export function sortByPriority(cards) {
  const rank = (priority) => {
    const index = PRIORITIES.indexOf(priority);
    return index === -1 ? PRIORITIES.length : index;
  };
  return [...cards].sort((a, b) => rank(a.priority) - rank(b.priority));
}

export function moveCard(cards, cardId, list) {
  return cards.map((card) => (card.id === cardId ? { ...card, list } : card));
}
