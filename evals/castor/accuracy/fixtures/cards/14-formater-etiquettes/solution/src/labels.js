/** Lit une liste d'étiquettes saisie à la main : « bug,front ». */
export function parseLabels(text) {
  return String(text).split(",");
}

/** « api, Bug, front » : tri alphabétique sans tenir compte de la casse. */
export function formatLabels(labels) {
  return [...labels].sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" })).join(", ");
}
