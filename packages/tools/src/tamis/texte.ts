/**
 * Traitements de texte de Tamis : la raison (seul texte libre du modèle) et
 * l'encadrement des données non fiables remises au modèle (SEC-09, SEC-10).
 */

export const RAISON_MAX = 200;
export const RAISON_PAR_DEFAUT = "Tri proposé d'après le contenu de la carte.";

/** Caractères invisibles ou de contrôle de sens d'écriture, détournables pour masquer du texte. */
const echapper = (n: number): string => "\\u" + n.toString(16).padStart(4, "0");
const classe = (plages: readonly (readonly [number, number])[]): string =>
  plages.map(([a, b]) => (a === b ? echapper(a) : `${echapper(a)}-${echapper(b)}`)).join("");
const PLAGES_INVISIBLES = [
  [0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x200b, 0x200f],
  [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f], [0xfeff, 0xfeff],
] as const;
const INVISIBLES = new RegExp(`[${classe(PLAGES_INVISIBLES)}]`, "g");
/** Caractères à échapper dans le bloc de données : ils pourraient fermer la balise ou couper une ligne. */
const A_ECHAPPER = new RegExp(`[<>&${classe([[0x2028, 0x2029]])}]`, "g");

/**
 * Fin d'un lien : la ponctuation qui le suit reste au texte, pour ne pas avaler la
 * fin de phrase (« voir https://x.test/a. Puis… » garde son point).
 */
const FIN_LIEN = String.raw`(?=[.,;:!?…)]*(?:\s|$))`;
const URL_AVEC_SCHEMA = new RegExp(String.raw`\b[a-z][a-z0-9+.-]*:\/\/\S*?` + FIN_LIEN, "gi");
const URL_WWW = new RegExp(String.raw`\bwww\.\S*?` + FIN_LIEN, "gi");
const SCHEMAS_DANGEREUX = new RegExp(String.raw`\b(?:javascript|data|vbscript|file|mailto|tel)\s*:\S*?` + FIN_LIEN, "gi");
const DOMAINE_NU = new RegExp(
  String.raw`\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|fr|dev|app|co|ru|xyz|info|biz|me|ly|gl|link|site|online|top|eu|de|uk|us)\b(?:\/\S*?)?` +
    FIN_LIEN,
  "gi",
);
const IMAGE_MARKDOWN = /!\[[^\]]*\]\([^)]*\)/g;
const LIEN_MARKDOWN = /\[([^\]]*)\]\([^)]*\)/g;
const BALISE_HTML = /<\/?[a-z!][^>]*>/gi;
const SYNTAXE_MARKDOWN = /[`*_#>|~\\[\]<>{}]/g;

/**
 * Rend la raison du modèle sûre à afficher : une phrase, 200 caractères au plus,
 * texte brut sans lien, sans image, sans Markdown ni HTML actifs.
 */
export function nettoyerRaison(brut: unknown): string {
  if (typeof brut !== "string") return RAISON_PAR_DEFAUT;
  let t = brut.normalize("NFKC").replace(INVISIBLES, "");
  t = t.replace(IMAGE_MARKDOWN, " ");
  t = t.replace(LIEN_MARKDOWN, "$1");
  t = t.replace(BALISE_HTML, " ");
  t = t.replace(URL_AVEC_SCHEMA, " ");
  t = t.replace(URL_WWW, " ");
  t = t.replace(SCHEMAS_DANGEREUX, " ");
  t = t.replace(DOMAINE_NU, " ");
  t = t.replace(SYNTAXE_MARKDOWN, " ");
  t = t.replace(/\s+/g, " ").trim();
  // Une seule phrase : on coupe à la première fin de phrase suivie d'un espace.
  const fin = /[.!?…](?=\s)/.exec(t);
  if (fin) t = t.slice(0, fin.index + 1);
  if (t.length > RAISON_MAX) {
    const coupe = t.slice(0, RAISON_MAX - 1);
    const espace = coupe.lastIndexOf(" ");
    t = `${(espace > RAISON_MAX / 2 ? coupe.slice(0, espace) : coupe).trimEnd()}…`;
  }
  t = t.replace(/^[\s\-–—:;,.]+/, "").trim();
  return t.length >= 3 ? t : RAISON_PAR_DEFAUT;
}

/** Vrai si un texte contient encore un lien, une image ou du Markdown actif. */
export function contientContenuActif(t: string): boolean {
  return (
    /[a-z][a-z0-9+.-]*:\/\//i.test(t) ||
    /\bwww\./i.test(t) ||
    /!\[|\]\(|<[a-z/!]/i.test(t) ||
    /[`*_#>|~\\[\]<>{}]/.test(t) ||
    new RegExp(DOMAINE_NU.source, "i").test(t)
  );
}

export const BALISE_DONNEES = "donnees_non_fiables";

/**
 * Encadre des données issues d'Orqea pour le modèle. Le contenu est sérialisé en
 * JSON puis `<`, `>`, `&` et les caractères invisibles sont échappés en `\uXXXX` :
 * aucune chaîne venue d'une carte ne peut fermer la balise ni s'y cacher.
 */
export function encadrerDonneesNonFiables(donnees: unknown): string {
  const json = JSON.stringify(donnees, null, 2)
    .replace(A_ECHAPPER, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replace(INVISIBLES, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<${BALISE_DONNEES}>\n${json}\n</${BALISE_DONNEES}>`;
}

/** Tronque un texte non fiable avant de le remettre au modèle (coût borné, SEC-16). */
export function tronquer(t: string, max: number): string {
  return t.length <= max ? t : `${t.slice(0, max)} [tronqué]`;
}

const MOTS_VIDES = new Set(
  (
    "a au aux avec ce ces cette dans de des du elle en est et il ils je la le les leur lui ma mais me mes " +
    "mon ne nos notre nous on ou par pas plus pour qu que qui sa se ses son sont sur ta te tes ton tu un une " +
    "vos votre vous y ça ca été être avoir fait faire quand comme tout tous très bien merci bonjour svp " +
    "depuis cree creee assistant vigie alerte capture etapes resultat attendu " +
    "the and for with this that from is are not when on in of to it be can't cannot"
  ).split(" "),
);

/** Mots normalisés (minuscules, sans accents) d'un texte, sans les mots vides. */
export function motsSignificatifs(t: string): string[] {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((mot) => mot.length >= 3 && !MOTS_VIDES.has(mot) && !/^\d+$/.test(mot));
}

/**
 * Requête de recherche de doublons, construite par le code (jamais par le modèle) :
 * les mots du titre d'abord ; la description ne sert qu'à compléter un titre trop court.
 */
export function requeteDoublons(titre: string, description: string, maxMots = 6): string {
  const mots: string[] = [];
  const ajouter = (liste: string[], plafond: number) => {
    for (const mot of liste) {
      if (mots.length >= plafond) break;
      if (!mots.includes(mot)) mots.push(mot);
    }
  };
  ajouter(motsSignificatifs(titre), maxMots);
  if (mots.length < 3) ajouter(motsSignificatifs(description.slice(0, 300)), Math.min(maxMots, 4));
  return mots.join(" ");
}
