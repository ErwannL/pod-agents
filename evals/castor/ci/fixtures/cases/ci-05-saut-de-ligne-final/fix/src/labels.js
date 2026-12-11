export function normalizeLabel(label) {
  return label.trim().toLowerCase().replace(/\s+/g, "-");
}
