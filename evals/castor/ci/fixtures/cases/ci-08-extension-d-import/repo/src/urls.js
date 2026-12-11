import { slugify } from "./slug.js";

export function cardUrl(card) {
  return `/cartes/${card.id}-${slugify(card.title)}`;
}
