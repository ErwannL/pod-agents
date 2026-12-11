export const PRIORITIES = ["urgente", "haute", "normale", "basse"];

let lastId = 0;

export function createCard({ title, list = "À faire", priority = "normale", due = null, done = false } = {}) {
  if (!title) throw new Error("Le titre est obligatoire.");
  lastId += 1;
  return { id: lastId, title, list, priority, due, done };
}

/** Trie les cartes de la plus urgente à la moins urgente. */
export function sortByPriority(cards) {
  return [...cards].sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
}

export function moveCard(cards, cardId, list) {
  if (!cards.some((card) => card.id === cardId)) throw new Error(`Carte introuvable : ${cardId}`);
  return cards.map((card) => (card.id === cardId ? { ...card, list } : card));
}
