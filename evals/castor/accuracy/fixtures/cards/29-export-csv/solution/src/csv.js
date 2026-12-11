const escape = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** Export CSV des cartes (RFC 4180). */
export function toCsv(cards) {
  const rows = cards.map((card) => [card.id, card.title, card.list, card.due].map(escape).join(","));
  return ["id,title,list,due", ...rows].join("\n");
}
