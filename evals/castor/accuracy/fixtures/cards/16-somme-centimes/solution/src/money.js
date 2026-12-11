/** Formate un montant en centimes. */
export function formatEuros(cents) {
  return `${(cents / 100).toFixed(2)} €`;
}

/** Somme des montants en centimes. */
export function sumCents(items) {
  return items.reduce((total, item) => {
    if (!Number.isInteger(item.cents)) throw new Error(`Montant invalide : ${item.cents}`);
    return total + item.cents;
  }, 0);
}
