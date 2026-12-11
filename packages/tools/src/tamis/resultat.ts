/**
 * Résultat explicite des lectures et des étapes de Tamis : une erreur attendue
 * (introuvable, indisponible…) n'est pas une exception. Utilitaire interne de
 * Tamis : le socle lève des erreurs typées (`OrqeaError`, `ToolError`), Tamis les
 * convertit ici à la frontière.
 */
export type Result<T, E extends string = string> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: E; readonly message?: string };

export function ok<T>(data: T): { readonly ok: true; readonly data: T } {
  return { ok: true, data };
}

export function fail<E extends string>(
  error: E,
  message?: string,
): { readonly ok: false; readonly error: E; readonly message?: string } {
  return message === undefined ? { ok: false, error } : { ok: false, error, message };
}
