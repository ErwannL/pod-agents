export function summary(cards, today) {
  return {
    total: cards.length,
    done: cards.filter((card) => card.done).length,
    overdue: cards.filter((card) => !card.done && card.due !== null && card.due < today).length,
  };
}
