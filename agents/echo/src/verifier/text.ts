/**
 * Lecture du texte rédigé : liens Markdown, adresses nues, dates et nombres.
 */

export interface FoundLink {
  readonly url: string;
  /** Texte du lien Markdown ; null pour une adresse nue. */
  readonly label: string | null;
  readonly image: boolean;
  readonly raw: string;
}

// [texte](url "titre") ou ![alt](url) ; le texte peut contenir un niveau de crochets.
const MARKDOWN_LINK = /(!?)\[((?:[^[\]\n]|\[[^\]\n]*\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
// Liens de référence : [texte]: url
const REFERENCE_DEFINITION = /^\s{0,3}\[[^\]\n]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/gm;
const BARE_URL = /\b(?:https?|ftp):\/\/[^\s<>()[\]"'`]+/gi;

function trimUrl(url: string): string {
  return url.replace(/[.,;:!?»”'"]+$/u, "");
}

/** Tous les liens du texte : Markdown, images, définitions de référence, adresses nues. */
export function extractLinks(text: string): FoundLink[] {
  const links: FoundLink[] = [];
  let rest = text.replace(MARKDOWN_LINK, (raw, bang: string, label: string, url: string) => {
    links.push({ url, label, image: bang === "!", raw });
    return " ";
  });
  rest = rest.replace(REFERENCE_DEFINITION, (raw, url: string) => {
    links.push({ url, label: null, image: false, raw });
    return " ";
  });
  for (const match of rest.matchAll(BARE_URL)) {
    links.push({ url: trimUrl(match[0]), label: null, image: false, raw: match[0] });
  }
  return links;
}

/** Le texte sans ses liens : chaque lien Markdown est remplacé par `replacement`. */
export function withoutLinks(text: string, replacement = " "): string {
  return text.replace(MARKDOWN_LINK, replacement).replace(REFERENCE_DEFINITION, " ").replace(BARE_URL, " ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Retire du texte chaque occurrence des noms donnés (insensible à la casse). */
export function withoutNames(text: string, names: readonly string[]): string {
  let out = text;
  for (const name of names) {
    if (name.trim().length < 2) continue;
    out = out.replace(new RegExp(escapeRegExp(name), "giu"), " ");
  }
  return out;
}

export function containsName(text: string, name: string): boolean {
  if (name.trim().length < 2) return false;
  return new RegExp(`(?<![\\p{L}\\d])${escapeRegExp(name)}(?![\\p{L}\\d])`, "iu").test(text);
}

const MONTHS_FR =
  "janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre|janv\\.?|f[ée]vr?\\.?|avr\\.?|juil\\.?|sept\\.?|oct\\.?|nov\\.?|d[ée]c\\.?";
const MONTHS_EN =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan\\.?|feb\\.?|mar\\.?|apr\\.?|jun\\.?|jul\\.?|aug\\.?|sept?\\.?|oct\\.?|nov\\.?|dec\\.?";
const MONTHS = `(?:${MONTHS_FR}|${MONTHS_EN})(?!\\p{L})`;
const DAY = "\\d{1,2}(?:er|e|st|nd|rd|th)?";
const RANGE_SEP = "(?:\\s*(?:-|–|—|au|à|et|to|and)\\s*)";

const DATE_PATTERNS: readonly RegExp[] = [
  // ISO, avec ou sans heure
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
  // 03/12, 03/12/2026, 3.12.2026
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
  /\b\d{1,2}\.\d{1,2}\.\d{4}\b/g,
  // du 1er au 7 décembre 2026, 1–7 December 2026
  new RegExp(`(?<![\\p{L}\\d])${DAY}${RANGE_SEP}${DAY}\\s+(?:of\\s+)?${MONTHS}(?:,?\\s+\\d{4})?`, "giu"),
  // 3 décembre 2026, 3rd of December
  new RegExp(`(?<![\\p{L}\\d])${DAY}\\s+(?:of\\s+)?${MONTHS}(?:,?\\s+\\d{4})?`, "giu"),
  // December 3–7, 2026 ; December 3rd
  new RegExp(`(?<![\\p{L}\\d])${MONTHS}\\s+${DAY}(?:${RANGE_SEP}${DAY})?(?:,?\\s+\\d{4})?`, "giu"),
  // décembre 2026
  new RegExp(`(?<![\\p{L}\\d])${MONTHS}\\s+\\d{4}`, "giu"),
  // 1er (jour), 10 h 30, 10h, 10:30, 9 am
  /(?<![\p{L}\d])\d{1,2}er(?![\p{L}\d])/giu,
  /(?<![\p{L}\d])\d{1,2}\s?h\s?\d{2}(?![\p{L}\d])/giu,
  /(?<![\p{L}\d])\d{1,2}\s?h(?![\p{L}\d])/giu,
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/g,
  /(?<![\p{L}\d])\d{1,2}\s?(?:am|pm)(?![\p{L}\d])/giu,
  // semaine 49, S49, W49, T4, Q4
  /(?<![\p{L}\d])(?:semaine|week|sem\.|wk)\s*(?:n[°o]\s*)?\d{1,2}(?![\p{L}\d])/giu,
  /(?<![\p{L}\d])[SWTQ]\d{1,2}(?![\p{L}\d])/gu,
  // années seules
  /(?<![\p{L}\d])(?:19|20)\d{2}(?![\p{L}\d])/gu,
];

export function withoutDates(text: string): string {
  let out = text;
  for (const pattern of DATE_PATTERNS) out = out.replace(pattern, " ");
  return out;
}

/** Marqueurs de listes numérotées et de titres numérotés (« 1. », « ## 2) »). */
export function withoutListMarkers(text: string): string {
  return text.replace(/^(\s*(?:#{1,6}\s*)?)\d+[.)](?=\s)/gm, "$1");
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  six: 6,
  sept: 7,
  huit: 8,
  dix: 10,
  onze: 11,
  douze: 12,
  treize: 13,
  quatorze: 14,
  quinze: 15,
  seize: 16,
  "dix-sept": 17,
  "dix-huit": 18,
  "dix-neuf": 19,
  vingt: 20,
  trente: 30,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
};
// « un », « une », « one », « neuf » (adjectif) sont ambigus et volontairement ignorés.
const NUMBER_WORD_PATTERN = new RegExp(
  `(?<![\\p{L}\\d-])(${Object.keys(NUMBER_WORDS)
    .sort((a, b) => b.length - a.length)
    .join("|")})(?![\\p{L}\\d-])`,
  "giu",
);

const VERSION_PATTERN = /(?<![\p{L}\d])v?\d+(?:\.\d+){2,}(?![\p{L}\d])|(?<![\p{L}\d])v\d+(?:\.\d+)?(?![\p{L}\d])/giu;
const NUMBER_PATTERN = /(?<![\p{L}\d.,])\d+(?:[.,]\d+)?(?![\p{L}\d])/gu;

export interface NumberMention {
  readonly value: number;
  readonly raw: string;
}

export interface NumberScan {
  readonly numbers: readonly NumberMention[];
  /** Numéros de version (« v2.3.1 ») : admis seulement s'ils figurent dans la demande. */
  readonly versions: readonly string[];
}

/**
 * Nombres d'un texte déjà débarrassé de ses liens, des noms collectés et des dates.
 * Chiffres arabes et nombres écrits en toutes lettres (de deux à trente).
 */
export function scanNumbers(text: string): NumberScan {
  const versions: string[] = [];
  const rest = text.replace(VERSION_PATTERN, (raw) => {
    versions.push(raw);
    return " ";
  });
  const numbers: NumberMention[] = [];
  for (const match of rest.matchAll(NUMBER_PATTERN)) {
    numbers.push({ value: Number(match[0].replace(",", ".")), raw: match[0] });
  }
  for (const match of rest.matchAll(NUMBER_WORD_PATTERN)) {
    const word = match[0].toLowerCase();
    const value = NUMBER_WORDS[word];
    if (value !== undefined) numbers.push({ value, raw: match[0] });
  }
  return { numbers, versions };
}

/** Prépare un texte pour la recherche de nombres. */
export function numericView(text: string, names: readonly string[]): string {
  return withoutListMarkers(withoutDates(withoutNames(withoutLinks(text), names)));
}

export function excerpt(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Découpe en phrases (et en lignes). */
export function sentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?…])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
