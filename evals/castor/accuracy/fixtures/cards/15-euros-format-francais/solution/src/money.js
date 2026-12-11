/** Formate un montant en centimes au format français : « 1 234,56 € ». */
export function formatEuros(cents) {
  const sign = cents < 0 ? "-" : "";
  const [units, decimals] = (Math.abs(cents) / 100).toFixed(2).split(".");
  const grouped = units.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${grouped},${decimals} €`;
}
