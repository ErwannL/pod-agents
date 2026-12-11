/** Lit une liste d'étiquettes saisie à la main : « bug,front ». */
export function parseLabels(text) {
  const seen = new Set();
  return String(text)
    .split(",")
    .filter((label) => {
      const key = label.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
