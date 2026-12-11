/** Formate une durée en millisecondes. */
export function formatDuration(ms) {
  const minutes = Math.round(ms / 60_000);
  return `${minutes} min`;
}

/** Lit « 1h30 », « 2h », « 45min » ; renvoie des millisecondes. */
export function parseDuration(text) {
  const match = /^\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*(?:min)?)?\s*$/i.exec(String(text));
  if (!match || (match[1] === undefined && match[2] === undefined)) throw new Error(`Durée invalide : ${text}`);
  return (Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * 60_000;
}
