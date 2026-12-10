/**
 * Repérage des formulations qui jugent une personne : classement, comparaison entre membres,
 * appréciation de l'effort, félicitations ou reproches. Écho décrit le travail, jamais la
 * valeur de quelqu'un (cahier d'Écho, « Hors périmètre »).
 *
 * Le repérage est volontairement prudent : il vise les tournures connues (français et
 * anglais) et les phrases qui associent un membre nommé à une appréciation.
 */

import { containsName, excerpt, sentences } from "./text.js";

const GENERIC_PATTERNS: readonly RegExp[] = [
  // Classements
  /(?<!\p{L})(classement|palmarès|podium|hit-parade|tableau d'honneur)(?!\p{L})/iu,
  /(?<!\p{L})(le|la|les) (plus|moins) (productifs?|productives?|actifs?|actives?|efficaces?|investis?|investies?|performants?|performantes?|impliqués?|impliquées?|rapides?|lents?|lentes?|prolifiques?)(?!\p{L})/iu,
  /(?<!\p{L})(meilleurs?|meilleures?|pires?) (contributeurs?|contributrices?|éléments?|performeurs?|membres?|élèves?)(?!\p{L})/iu,
  /(?<!\p{L})(en tête|dernier du classement|lanterne rouge|top \d+)(?!\p{L})/iu,
  /(?<!\p{L})(champion|championne|star|mvp|héros|héroïne)(?!\p{L})/iu,
  // Appréciation de l'effort
  /(?<!\p{L})a (très |trop |assez )?peu (travaillé|contribué|avancé|produit|fait)(?!\p{L})/iu,
  /(?<!\p{L})n['’]a (rien|pas|guère|presque rien) (fait|travaillé|produit|avancé|contribué|livré)(?!\p{L})/iu,
  /(?<!\p{L})(peu|pas assez|insuffisamment) (actif|active|productif|productive|impliqué|impliquée|investi|investie|présent|présente)(?!\p{L})/iu,
  /(?<!\p{L})(paresseu\w*|fainéant\w*|improductif|improductive|inefficace|manque d['’](implication|investissement|effort)|manque de (motivation|sérieux|rigueur))/iu,
  /(?<!\p{L})(ne fait (rien|pas grand-chose)|traîne|se repose sur)(?!\p{L})/iu,
  // Félicitations, reproches, superlatifs sur une personne ou son travail
  /(?<!\p{L})(bravo|félicitations|chapeau|merci à|honte)(?!\p{L})/iu,
  /(?<!\p{L})(excellent|remarquable|exceptionnel|formidable|impressionnant|brillant|admirable|décevant|médiocre|lamentable)(e|s|es)? (travail|boulot|performance|contribution|effort|implication|semaine|équipe)(?!\p{L})/iu,
  /(?<!\p{L})(travail|boulot|performance|contribution|effort|implication) (excellent|remarquable|exceptionnel|formidable|impressionnant|brillant|admirable|décevant|médiocre|insuffisant)(e|s|es)?(?!\p{L})/iu,
  // Anglais
  /(?<!\p{L})(ranking|leaderboard|top performer|star performer|mvp|hall of fame)(?!\p{L})/iu,
  /(?<!\p{L})(most|least) (productive|active|efficient|engaged|prolific)(?!\p{L})/iu,
  /(?<!\p{L})(best|worst) (contributor|performer|team member)s?(?!\p{L})/iu,
  /(?<!\p{L})(underperform\w*|slacking|slacker|lazy|did (very )?little|did nothing|barely (worked|contributed)|not pulling (his|her|their) weight)(?!\p{L})/iu,
  /(?<!\p{L})(great job|well done|kudos|congratulations|shout-?out|outstanding work|impressive work|disappointing work)(?!\p{L})/iu,
];

/** Appréciations qui, associées à un membre nommé, deviennent un jugement de la personne. */
const ACTOR_APPRAISAL =
  /(?<!\p{L})(peu|guère|rien|pas grand-chose|à peine|seulement|davantage|le plus|la plus|le moins|la moins|insuffisant\w*|little|nothing|barely|hardly|only|the most|the least)(?!\p{L})|(?<!\p{L})(plus|moins)(?!\p{L}).{0,40}(?<!\p{L})que(?!\p{L})|(?<!\p{L})(more|less|fewer)(?!\p{L}).{0,40}(?<!\p{L})than(?!\p{L})/iu;
const COMPARATIVE = /(?<!\p{L})(plus|moins|davantage|autant|more|less|fewer|than)(?!\p{L})/iu;

export interface JudgementFinding {
  readonly sentence: string;
  readonly reason: "pattern" | "actor_appraisal" | "actor_comparison";
}

function actorAliases(names: readonly string[]): string[] {
  const aliases = new Set<string>();
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed.length >= 3) aliases.add(trimmed);
    const first = trimmed.split(/\s+/)[0];
    if (first && first.length >= 3) aliases.add(first);
  }
  return [...aliases];
}

/**
 * @param text Texte à examiner, débarrassé au préalable des liens et des titres de cartes
 *             (un titre comme « Rien à signaler » n'est pas un jugement).
 */
export function findPersonJudgements(text: string, actorNames: readonly string[]): JudgementFinding[] {
  const aliases = actorAliases(actorNames);
  const findings: JudgementFinding[] = [];
  for (const sentence of sentences(text)) {
    if (GENERIC_PATTERNS.some((p) => p.test(sentence))) {
      findings.push({ sentence: excerpt(sentence), reason: "pattern" });
      continue;
    }
    const named = new Set(aliases.filter((alias) => containsName(sentence, alias)));
    if (named.size === 0) continue;
    if (ACTOR_APPRAISAL.test(sentence)) {
      findings.push({ sentence: excerpt(sentence), reason: "actor_appraisal" });
    } else if (named.size >= 2 && COMPARATIVE.test(sentence)) {
      findings.push({ sentence: excerpt(sentence), reason: "actor_comparison" });
    }
  }
  return findings;
}
