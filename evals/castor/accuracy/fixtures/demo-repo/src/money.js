/** Formate un montant en centimes. */
export function formatEuros(cents) {
  return `${(cents / 100).toFixed(2)} €`;
}
