/** Formate une durée en millisecondes. */
export function formatDuration(ms) {
  const minutes = Math.round(ms / 60_000);
  return `${minutes} min`;
}
