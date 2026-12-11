import { formatCents } from "./money.js";

export function invoiceLine(item) {
  return `${item.label} : ${formatCents(item.price * item.quantity)}`;
}
