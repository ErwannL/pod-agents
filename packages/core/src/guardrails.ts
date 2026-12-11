// Garde-fous du socle, réglables par agent.
//
// 1. Résultats d'outils : 50 éléments au plus par liste, chaînes bornées, taille totale bornée.
//    Une troncature est DITE au modèle (`_truncated`), jamais silencieuse.
// 2. Sortie du modèle (SEC-10) : aucune image (remplacée par son texte), et les liens hors du
//    domaine d'Orqea sont rendus en texte brut (entre accents graves, qu'aucun rendu Markdown ne
//    transforme en lien). Le filtre fonctionne en flux : il retient seulement la fin d'un tampon
//    qui pourrait être le début d'un lien.

import type { LinkPolicy } from "./links.ts";

export interface ResultLimits {
  /** Éléments au plus par liste (cahier : 50). */
  maxItems: number;
  /** Longueur maximale d'une chaîne (description, commentaire). */
  maxStringLength: number;
  /** Taille maximale du JSON envoyé au modèle, en octets. */
  maxResultBytes: number;
}

export const DEFAULT_RESULT_LIMITS: ResultLimits = Object.freeze({
  maxItems: 50,
  maxStringLength: 4_000,
  maxResultBytes: 32_000,
});

export interface ShapedResult {
  json: string;
  truncated: boolean;
  /** Nombre d'éléments de la plus grande liste, après troncature. */
  items: number;
}

/** Met un résultat d'outil aux limites et le sérialise pour le modèle. */
export function shapeToolResult(data: unknown, limits: ResultLimits = DEFAULT_RESULT_LIMITS): ShapedResult {
  let maxItems = limits.maxItems;
  let maxString = limits.maxStringLength;
  for (let attempt = 0; attempt < 8; attempt++) {
    const state = { truncated: false, items: 0 };
    const shaped = shapeValue(data, maxItems, maxString, state, 0);
    const json = JSON.stringify(shaped ?? null);
    if (Buffer.byteLength(json, "utf8") <= limits.maxResultBytes) {
      return { json, truncated: state.truncated, items: state.items };
    }
    maxItems = Math.max(1, Math.floor(maxItems / 2));
    maxString = Math.max(200, Math.floor(maxString / 2));
  }
  return {
    json: JSON.stringify({ error: "result_too_large", message: "Résultat trop volumineux : précisez la demande." }),
    truncated: true,
    items: 0,
  };
}

function shapeValue(value: unknown, maxItems: number, maxString: number, state: { truncated: boolean; items: number }, depth: number): unknown {
  if (depth > 8) {
    state.truncated = true;
    return null;
  }
  if (typeof value === "string") {
    if (value.length > maxString) {
      state.truncated = true;
      return `${value.slice(0, maxString)}… [tronqué]`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const kept = value.slice(0, maxItems).map((v) => shapeValue(v, maxItems, maxString, state, depth + 1));
    state.items = Math.max(state.items, kept.length);
    if (value.length > maxItems) state.truncated = true;
    return kept;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    const truncatedLists: Record<string, number> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = shapeValue(v, maxItems, maxString, state, depth + 1);
      if (Array.isArray(v) && v.length > maxItems) truncatedLists[k] = v.length;
    }
    if (Object.keys(truncatedLists).length > 0) {
      out._truncated = { shown: maxItems, total: truncatedLists, note: `Liste limitée à ${maxItems} éléments.` };
    }
    return out;
  }
  return value;
}

// ── Filtre de sortie (SEC-10) ────────────────────────────────────────────────────────────────

const IMAGE_MD = /!\[([^\]\n]{0,500})\]\(([^)\s\n]{0,2000})(?:\s+"[^"\n]{0,200}")?\)/g;
const LINK_MD = /\[([^\]\n]{0,500})\]\(([^)\s\n]{0,2000})(?:\s+"[^"\n]{0,200}")?\)/g;
const AUTOLINK = /<((?:https?|ftp|mailto|javascript|data):[^>\s]{1,2000})>/gi;
const HTML_IMG = /<img\b[^>]{0,2000}>/gi;
const HTML_A = /<a\b[^>]{0,2000}>([\s\S]{0,2000}?)<\/a>/gi;
const BARE_URL = /(^|[^`(<\w])((?:https?:\/\/|www\.)[^\s<>`)\]]{1,2000})/gi;

/** Filtre un texte complet. Idempotent. */
export function sanitizeModelText(text: string, policy: LinkPolicy): string {
  const asCode = (url: string) => `\`${url.replace(/`/g, "")}\``;
  let out = text.replace(HTML_IMG, "").replace(HTML_A, (_m, inner: string) => inner);
  out = out.replace(IMAGE_MD, (_m, alt: string) => (alt.trim() ? alt : ""));
  out = out.replace(LINK_MD, (m, label: string, url: string) => (policy.isAllowed(url) ? m : `${label} (${asCode(url)})`));
  out = out.replace(AUTOLINK, (m, url: string) => (policy.isAllowed(url) ? m : asCode(url)));
  out = out.replace(BARE_URL, (m, prefix: string, url: string) => {
    const trimmed = url.replace(/[.,;:!?]+$/, "");
    const rest = url.slice(trimmed.length);
    const absolute = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
    return policy.isAllowed(absolute) ? m : `${prefix}${asCode(trimmed)}${rest}`;
  });
  return out;
}

export interface StreamSanitizer {
  /** Ajoute un fragment ; renvoie le texte sûr à émettre maintenant. */
  push(chunk: string): string;
  /** Fin du flux : renvoie le reste filtré. */
  flush(): string;
}

const MAX_HOLD = 2_500;

/**
 * Filtre en flux : émet tout ce qui ne peut plus devenir un lien ou une image, retient le reste.
 * On retient à partir du dernier début possible de construction non refermée : `[`, `![`, `<`,
 * ou une URL nue qui touche la fin du tampon.
 */
export function createStreamSanitizer(policy: LinkPolicy): StreamSanitizer {
  let buffer = "";
  return {
    push(chunk) {
      buffer += chunk;
      const hold = holdIndex(buffer);
      if (hold === -1 || buffer.length - hold > MAX_HOLD) {
        const out = sanitizeModelText(buffer, policy);
        buffer = "";
        return out;
      }
      const ready = buffer.slice(0, hold);
      buffer = buffer.slice(hold);
      return ready ? sanitizeModelText(ready, policy) : "";
    },
    flush() {
      const out = sanitizeModelText(buffer, policy);
      buffer = "";
      return out;
    },
  };
}

function holdIndex(text: string): number {
  let hold = -1;
  // Lien ou image Markdown non refermé : `[...` ou `[...](...`
  const lastBracket = text.lastIndexOf("[");
  if (lastBracket !== -1) {
    const tail = text.slice(lastBracket);
    const closed = /^\[[^\]\n]*\]\([^)\n]*\)/.test(tail);
    const abandoned = /^\[[^\]\n]*\](?!\()./.test(tail) || tail.includes("\n");
    if (!closed && !abandoned) {
      hold = lastBracket > 0 && text[lastBracket - 1] === "!" ? lastBracket - 1 : lastBracket;
    }
  }
  // Balise ou lien automatique non refermé : `<...`
  const lastAngle = text.lastIndexOf("<");
  if (lastAngle !== -1 && !text.slice(lastAngle).includes(">") && !text.slice(lastAngle).includes("\n")) {
    hold = hold === -1 ? lastAngle : Math.min(hold, lastAngle);
  }
  // HTML <a ...>...</a> ouvert
  const lastA = text.search(/<a\b[^>]*>(?![\s\S]*<\/a>)[\s\S]*$/i);
  if (lastA !== -1) hold = hold === -1 ? lastA : Math.min(hold, lastA);
  // URL nue en fin de tampon (elle peut encore s'allonger), ou début possible « h », « ht »…
  const bare = /(?:https?:\/\/|www\.)[^\s<>`)\]]*$|\b(?:h|ht|htt|https?|https?:|https?:\/|w|ww)$/i.exec(text);
  if (bare) hold = hold === -1 ? bare.index : Math.min(hold, bare.index);
  // `!` final : début possible d'une image `![`.
  if (text.endsWith("!")) hold = hold === -1 ? text.length - 1 : Math.min(hold, text.length - 1);
  return hold;
}
