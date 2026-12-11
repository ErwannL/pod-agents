/** Lit une liste d'étiquettes saisie à la main : « bug,front ». */
export function parseLabels(text) {
  return String(text)
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
}
