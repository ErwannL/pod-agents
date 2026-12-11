/** Formate un montant en centimes ; négatif entre parenthèses. */
export function formatEuros(cents) {
  if (cents < 0) return `(${(-cents / 100).toFixed(2)} €)`;
  return `${(cents / 100).toFixed(2)} €`;
}
