export function parseDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Date invalide : ${value}`);
  return date;
}

/** Vrai si l'échéance de la carte est passée. */
export function isOverdue(card, now = new Date()) {
  if (!card.due || card.done) return false;
  return parseDate(card.due).getTime() < now.getTime();
}

export function formatDate(value) {
  return parseDate(value).toISOString().slice(0, 10);
}
