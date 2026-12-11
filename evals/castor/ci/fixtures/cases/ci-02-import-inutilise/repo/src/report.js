import { readFileSync } from "node:fs";
import { formatCents } from "./money.js";

export function reportLine(order) {
  return `Commande ${order.id} : ${formatCents(order.total)}`;
}
