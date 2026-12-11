/** Renvoie la liste des erreurs du titre d'une carte (vide si le titre est valide). */
export function validateTitle(title) {
  const errors = [];
  if (!title || !String(title).trim()) errors.push("Le titre est obligatoire.");
  return errors;
}
