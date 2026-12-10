/**
 * Masquage des secrets dans tout ce qui sort d'un outil de Castor (résultat rendu au modèle,
 * journal). Orqea ne doit jamais renvoyer le jeton GitHub ; ceci est une défense en profondeur
 * (extension de SEC-11).
 */

export const REDACTED = "[secret masqué]";

const SECRET_PATTERNS: readonly RegExp[] = [
  // Jetons GitHub : classiques, fins (fine-grained), applications, OAuth, refresh.
  /\bgh[pousr]_[A-Za-z0-9]{20,255}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/g,
  // URL avec identifiants (https://x-access-token:…@github.com/…)
  /(https?:\/\/)[^\s/@:]+:[^\s/@]+@/g,
  // En-têtes d'autorisation
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  // Clés privées
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // Clés d'API de modèles
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-[A-Za-z0-9]{32,}\b/g,
];

export interface Redactor {
  text(value: string): string;
  value<T>(value: T): T;
}

/**
 * Construit un masqueur. `knownSecrets` : valeurs exactes à masquer en plus des motifs
 * (par exemple le jeton `pod` de la requête, si l'adaptateur du socle le connaît).
 */
export function createRedactor(knownSecrets: readonly string[] = []): Redactor {
  const exact = knownSecrets.filter((secret) => secret.length >= 8);
  const text = (input: string): string => {
    let output = input;
    for (const secret of exact) output = output.split(secret).join(REDACTED);
    for (const pattern of SECRET_PATTERNS) {
      output = output.replace(pattern, (_match, prefix: unknown) =>
        typeof prefix === "string" && /^https?:\/\/$/.test(prefix) ? `${prefix}${REDACTED}@` : REDACTED,
      );
    }
    return output;
  };
  const value = <T>(input: T): T => redactDeep(input, text) as T;
  return { text, value };
}

function redactDeep(input: unknown, text: (value: string) => string): unknown {
  if (typeof input === "string") return text(input);
  if (Array.isArray(input)) return input.map((item) => redactDeep(item, text));
  if (input !== null && typeof input === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(input as Record<string, unknown>)) {
      output[key] = redactDeep(item, text);
    }
    return output;
  }
  return input;
}

/** Vrai si le texte contient un motif de secret connu. */
export function containsSecret(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    const found = pattern.test(value);
    pattern.lastIndex = 0;
    return found;
  });
}
