/**
 * Transforme un texte en identifiant d'URL : minuscules, mots séparés par des tirets.
 */
export function slugify(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
}
