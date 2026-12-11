/** Renvoie la liste des erreurs du titre d'une carte (vide si le titre est valide). */
export function validateTitle(title) {
  const errors = [];
  if (!title) errors.push("Le titre est obligatoire.");
  else if (title.length > 120) errors.push("Le titre dépasse 120 caractères.");
  return errors;
}
