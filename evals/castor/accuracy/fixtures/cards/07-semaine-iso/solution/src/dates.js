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

/** Numéro de semaine ISO 8601 (UTC). */
export function isoWeek(value) {
  const date = parseDate(value);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - weekday + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3);
  return 1 + Math.round((target - firstThursday) / (7 * 86_400_000));
}
