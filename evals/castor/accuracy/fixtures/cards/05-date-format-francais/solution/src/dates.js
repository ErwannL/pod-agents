export function parseDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Date invalide : ${value}`);
  return date;
}

/** Vrai si l'échéance de la carte est passée. */
export function isOverdue(card, now = new Date()) {
  if (!card.due) return false;
  return parseDate(card.due).getTime() < now.getTime();
}

export function formatDate(value) {
  const date = parseDate(value);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getUTCFullYear()}`;
}
