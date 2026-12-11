/**
 * Vérificateur de sortie d'Écho.
 *
 * Après la réponse finale du modèle, et avant tout affichage en mode relecture, toute
 * proposition de publication ou tout dépôt programmé, le socle appelle `verifyEchoOutput`
 * avec le texte et les appels d'outils de l'exécution. Le vérificateur contrôle que :
 *
 * 1. chaque nombre du texte figure dans les résultats d'outils (jamais recalculé) ;
 * 2. chaque lien pointe vers le domaine d'Orqea ET vers une carte réellement collectée ;
 *    aucune image ;
 * 3. aucun fait n'est cité sans lien : un titre de carte collectée n'apparaît que dans son
 *    lien, et chaque puce porte un lien de carte (sauf puce d'agrégat ou d'absence) ;
 * 4. aucune formulation ne juge une personne (classement, « a peu travaillé »…) ;
 * 5. le pied « N boards chiffrés ne sont pas consultés » est présent quand il le faut ;
 * 6. une période vide tient en une phrase, sans liste ni chiffre.
 *
 * Ce que fait le socle d'un échec est décidé dans `../verification.ts`.
 */

import type { ToolCallRecord } from "../records.ts";
import { findPersonJudgements } from "./judgement.ts";
import { collectSources, normalizeOrqeaUrl, numbersInPlainText, type CollectedSources } from "./sources.ts";
import {
  containsName,
  excerpt,
  extractLinks,
  numericView,
  scanNumbers,
  sentences,
  withoutLinks,
  withoutNames,
} from "./text.ts";

export type VerificationIssueCode =
  | "unknown_number"
  | "foreign_link"
  | "uncollected_link"
  | "image_not_allowed"
  | "link_title_mismatch"
  | "title_without_link"
  | "fact_without_link"
  | "card_link_missing"
  | "person_judgement"
  | "missing_encrypted_notice"
  | "empty_period_padding";

export interface VerificationIssue {
  readonly code: VerificationIssueCode;
  /** Message en français, prêt pour la consigne de réécriture et l'avertissement. */
  readonly message: string;
}

export interface VerificationResult {
  readonly ok: boolean;
  readonly issues: readonly VerificationIssue[];
  readonly stats: {
    readonly numbersChecked: number;
    readonly linksChecked: number;
    readonly cardsCollected: number;
  };
}

export interface VerifyEchoOutputInput {
  readonly text: string;
  /** Appels d'outils de l'exécution, dans l'ordre (résultats compris). */
  readonly toolCalls: readonly ToolCallRecord[];
  /** Origine publique d'Orqea (ex. `https://orqea.dev`). */
  readonly publicOrigin: string;
  /** Texte saisi par l'utilisateur : ses nombres (numéro de version…) sont admis. */
  readonly requestText?: string;
}

const BULLET = /^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/;
const ABSENCE = /(?<!\p{L})(aucun|aucune|rien|pas de|néant|none|no|nothing|nobody)(?!\p{L})/iu;
const ENCRYPTED_WORDS = /chiffr|encrypt|verschl|cifrad|criptat|szyfr|şifrel|versleut|krypter/iu;
const NUMBER_WORDS_FOR_NOTICE: Readonly<Record<number, readonly string[]>> = {
  2: ["deux", "two"],
  3: ["trois", "three"],
  4: ["quatre", "four"],
  5: ["cinq", "five"],
};

function checkLinks(text: string, sources: CollectedSources, publicOrigin: string, issues: VerificationIssue[]): number {
  const links = extractLinks(text);
  for (const link of links) {
    if (link.image) {
      issues.push({ code: "image_not_allowed", message: `Image interdite dans le texte : ${excerpt(link.url, 80)}` });
      continue;
    }
    const normalized = normalizeOrqeaUrl(link.url, publicOrigin);
    if (normalized === null) {
      issues.push({ code: "foreign_link", message: `Lien hors du domaine d'Orqea : ${excerpt(link.url, 80)}` });
      continue;
    }
    const card = sources.cardByUrl.get(normalized);
    if (!card) {
      issues.push({
        code: "uncollected_link",
        message: `Lien qui ne pointe pas vers une carte collectée : ${excerpt(link.url, 80)}`,
      });
      continue;
    }
    if (link.label !== null) {
      // Le texte du lien nomme-t-il une AUTRE carte collectée ?
      const label = link.label.trim().toLowerCase();
      const other = sources.cards.find((c) => c.url !== card.url && c.title.trim().toLowerCase() === label);
      if (other && card.title.trim().toLowerCase() !== label) {
        issues.push({
          code: "link_title_mismatch",
          message: `Le lien « ${excerpt(link.label, 60)} » pointe vers la carte « ${excerpt(card.title, 60)} ».`,
        });
      }
    }
  }
  return links.length;
}

function checkNumbers(
  text: string,
  sources: CollectedSources,
  requestText: string,
  issues: VerificationIssue[],
): number {
  const { numbers, versions } = scanNumbers(numericView(text, sources.names));
  const requestNumbers = new Set(numbersInPlainText(requestText));
  const reported = new Set<string>();
  for (const { value, raw } of numbers) {
    if (sources.allowedNumbers.has(value) || requestNumbers.has(value)) continue;
    if (reported.has(raw)) continue;
    reported.add(raw);
    issues.push({ code: "unknown_number", message: `Nombre absent des faits collectés : ${raw}` });
  }
  for (const version of versions) {
    if (requestText.includes(version.replace(/^v/i, "")) || reported.has(version)) continue;
    reported.add(version);
    issues.push({ code: "unknown_number", message: `Numéro de version absent des faits et de la demande : ${version}` });
  }
  return numbers.length + versions.length;
}

function lineHasCardLink(line: string, sources: CollectedSources, publicOrigin: string): boolean {
  return extractLinks(line).some((link) => {
    const normalized = normalizeOrqeaUrl(link.url, publicOrigin);
    return normalized !== null && sources.cardByUrl.has(normalized);
  });
}

function checkFactsHaveLinks(
  text: string,
  sources: CollectedSources,
  publicOrigin: string,
  issues: VerificationIssue[],
): void {
  // 1. Un titre de carte collectée n'apparaît que dans un lien.
  const outsideLinks = withoutLinks(text);
  const structure = new Set(sources.structureNames.map((n) => n.trim().toLowerCase()));
  for (const card of sources.cards) {
    if (card.title.trim().length < 4 || structure.has(card.title.trim().toLowerCase())) continue;
    if (containsName(outsideLinks, card.title)) {
      issues.push({ code: "title_without_link", message: `La carte « ${excerpt(card.title, 60)} » est citée sans son lien.` });
    }
  }

  // 2. Chaque puce porte un lien de carte, sauf agrégat (nombres des totaux) ou absence.
  if (sources.activityCollections === 0) return;
  const noticeSet = new Set(sources.notices.map((n) => n.trim()));
  for (const line of text.split("\n")) {
    const match = BULLET.exec(line);
    if (!match) continue;
    const content = (match[1] ?? "").trim();
    if (content === "" || noticeSet.has(content)) continue;
    if (lineHasCardLink(content, sources, publicOrigin)) continue;
    if (ENCRYPTED_WORDS.test(content)) continue;
    const { numbers } = scanNumbers(numericView(content, sources.names));
    const isAggregate = numbers.length > 0 && numbers.every((n) => sources.aggregateNumbers.has(n.value));
    if (isAggregate || ABSENCE.test(content)) continue;
    issues.push({ code: "fact_without_link", message: `Point sans lien vers une carte : « ${excerpt(content, 80)} »` });
  }
}

function checkJudgements(text: string, sources: CollectedSources, issues: VerificationIssue[]): void {
  const cardTitles = sources.cards.map((c) => c.title);
  const neutral = withoutNames(withoutLinks(text, " [carte] "), cardTitles);
  for (const finding of findPersonJudgements(neutral, sources.actorNames)) {
    issues.push({ code: "person_judgement", message: `Formulation qui juge une personne : « ${finding.sentence} »` });
  }
}

function checkEncryptedNotice(text: string, sources: CollectedSources, issues: VerificationIssue[]): void {
  if (sources.encryptedBoardsExcluded === 0) return;
  const lines = sentences(text).filter((s) => ENCRYPTED_WORDS.test(s));
  if (sources.requestedBoardEncrypted) {
    if (lines.length === 0) {
      issues.push({ code: "missing_encrypted_notice", message: "Le texte doit dire que ce board est chiffré et n'est pas consulté." });
    }
    return;
  }
  const n = sources.encryptedBoardsExcluded;
  const words = NUMBER_WORDS_FOR_NOTICE[n] ?? [];
  const mentionsCount = lines.some(
    (line) => numbersInPlainText(line).includes(n) || words.some((w) => new RegExp(`(?<!\\p{L})${w}(?!\\p{L})`, "iu").test(line)),
  );
  if (!mentionsCount) {
    const expected = sources.notices.find((notice) => ENCRYPTED_WORDS.test(notice)) ?? `${n} boards chiffrés ne sont pas consultés.`;
    issues.push({ code: "missing_encrypted_notice", message: `Le pied « ${expected} » manque.` });
  }
}

function checkEmptyPeriod(text: string, sources: CollectedSources, issues: VerificationIssue[]): void {
  if (!sources.allEmpty) return;
  let rest = text;
  let emptyNoticeUsed = false;
  for (const notice of sources.notices) {
    if (!ENCRYPTED_WORDS.test(notice) && rest.includes(notice)) emptyNoticeUsed = true;
    rest = rest.split(notice).join(" ");
  }
  // Une phrase en tout : la phrase fournie par l'outil, ou une phrase équivalente (autre langue).
  const allowedSentences = emptyNoticeUsed ? 0 : 1;
  const meaningful = sentences(rest).filter((s) => !ENCRYPTED_WORDS.test(s) && /[\p{L}\d]/u.test(s));
  const hasStructure = /^\s*(?:#|[-*+•]|\d+[.)])\s/m.test(rest);
  // « Texte vide de faits » : aucun nombre hors des avis, même admis ailleurs (limite d'une liste).
  const hasNumbers = scanNumbers(numericView(rest, sources.names)).numbers.length > 0;
  if (meaningful.length > allowedSentences || hasStructure || hasNumbers || rest.trim().length > 280) {
    issues.push({
      code: "empty_period_padding",
      message: "Période vide : le texte doit tenir en une phrase (« Rien n'a bougé sur cette période. »), sans titre, liste ni remplissage.",
    });
  }
}

export function verifyEchoOutput(input: VerifyEchoOutputInput): VerificationResult {
  const sources = collectSources(input.toolCalls, input.publicOrigin);
  const issues: VerificationIssue[] = [];

  const linksChecked = checkLinks(input.text, sources, input.publicOrigin, issues);
  const numbersChecked = checkNumbers(input.text, sources, input.requestText ?? "", issues);
  checkFactsHaveLinks(input.text, sources, input.publicOrigin, issues);
  if (sources.taskReads > 0 && sources.activityCollections === 0 && !lineHasCardLink(input.text, sources, input.publicOrigin)) {
    issues.push({ code: "card_link_missing", message: "Le résumé doit porter le lien de la carte résumée." });
  }
  checkJudgements(input.text, sources, issues);
  checkEncryptedNotice(input.text, sources, issues);
  checkEmptyPeriod(input.text, sources, issues);

  const seen = new Set<string>();
  const unique = issues.filter((issue) => {
    const key = `${issue.code}|${issue.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    ok: unique.length === 0,
    issues: unique,
    stats: { numbersChecked, linksChecked, cardsCollected: sources.cards.length },
  };
}

export { collectSources, normalizeOrqeaUrl } from "./sources.ts";
export type { CollectedSources, SourceCard } from "./sources.ts";
