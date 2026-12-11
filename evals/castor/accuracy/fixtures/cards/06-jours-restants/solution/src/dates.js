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
  return parseDate(value).toISOString().slice(0, 10);
}

/** Jours calendaires (UTC) entre maintenant et l'échéance ; négatif si elle est passée. */
export function daysUntil(due, now = new Date()) {
  const day = (date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.round((day(parseDate(due)) - day(parseDate(now))) / 86_400_000);
}
