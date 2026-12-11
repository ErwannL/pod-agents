/**
 * Vocabulaire fermé d'un board (étiquettes, listes, priorités) et validation des
 * choix du modèle contre ce vocabulaire. C'est la deuxième garantie de la liste
 * fermée : la première est l'`enum` des schémas (voir `schemas.ts`).
 */
import type { OrqeaClient, Result, UserContext } from "../../../../agents/tamis/src/socle.js";
import { fail, ok } from "../../../../agents/tamis/src/socle.js";
import type { Carte, Etiquette, ErreurLecture, Liste, Priorite } from "./orqea.js";
import { lireEtiquettes, lireListes, lirePriorites } from "./orqea.js";
import { nettoyerRaison } from "./texte.js";

export interface Vocabulaire {
  readonly boardId: number;
  readonly listes: readonly Liste[];
  readonly etiquettes: readonly Etiquette[];
  readonly priorites: readonly Priorite[];
}

export async function chargerVocabulaire(
  orqea: OrqeaClient,
  ctx: UserContext,
  boardId: number,
): Promise<Result<Vocabulaire, ErreurLecture>> {
  const [listes, etiquettes, priorites] = await Promise.all([
    lireListes(orqea, ctx, boardId),
    lireEtiquettes(orqea, ctx, boardId),
    lirePriorites(orqea, ctx, boardId),
  ]);
  if (!listes.ok) return listes;
  if (!etiquettes.ok) return etiquettes;
  if (!priorites.ok) return priorites;
  // Ceinture et bretelles : un élément qui se dirait d'un autre board est écarté.
  return ok({
    boardId,
    listes: listes.data.filter((l) => l.boardId === boardId).sort((a, b) => a.position - b.position),
    etiquettes: etiquettes.data.filter((e) => e.boardId === boardId),
    priorites: priorites.data.filter((p) => p.boardId === boardId).sort((a, b) => a.rang - b.rang),
  });
}

/** Informations manquantes qu'un signalement peut appeler (liste fermée). */
export const CODES_MANQUANTS = [
  "etapes_reproduction",
  "resultat_attendu",
  "environnement",
  "message_erreur",
] as const;
export type CodeManquant = (typeof CODES_MANQUANTS)[number];

export const LIBELLES_MANQUANTS: Readonly<Record<CodeManquant, string>> = {
  etapes_reproduction: "les étapes pour reproduire le problème",
  resultat_attendu: "le résultat attendu",
  environnement: "l'appareil, le navigateur ou la version utilisés",
  message_erreur: "le message d'erreur ou une capture d'écran",
};

export const NIVEAUX_CONFIANCE = ["haute", "faible"] as const;
export type Confiance = (typeof NIVEAUX_CONFIANCE)[number];

export const ETIQUETTES_MAX = 5;

/** Ce que le code sait de la carte au moment du tri ; rien ne vient du modèle. */
export interface CadreTri {
  readonly vocabulaire: Vocabulaire;
  readonly carte: Pick<Carte, "id" | "boardId" | "listId" | "etiquetteIds" | "prioriteId">;
  /** Liste surveillée par la délégation. */
  readonly listeSurveilleeId: number;
  /** Ids des candidats doublons chargés par le code (même board). */
  readonly candidatsDoublons: readonly number[];
}

/** Choix validés : chaque id appartient au vocabulaire du board de la carte. */
export interface ChoixTri {
  readonly etiquettes: readonly Etiquette[];
  readonly priorite: Priorite | null;
  readonly liste: Liste | null;
  readonly doublonIds: readonly number[];
  readonly manquants: readonly CodeManquant[];
  readonly confiance: Confiance;
  readonly raison: string;
}

export type ChampTri = "labelIds" | "priorityId" | "listId" | "duplicateIds" | "missing" | "confidence" | "reason";

export interface Refus {
  readonly champ: ChampTri | "inconnu";
  readonly motif: "hors_liste" | "format" | "champ_inconnu" | "trop_nombreux" | "sans_effet";
}

const CHAMPS_TRI: readonly string[] = [
  "labelIds",
  "priorityId",
  "listId",
  "duplicateIds",
  "missing",
  "confidence",
  "reason",
];

function estEntier(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

/**
 * Valide les arguments bruts du modèle contre le vocabulaire relu côté serveur.
 * Aucune coercition : un id doit être un entier du vocabulaire, sinon il est refusé.
 * Les valeurs valides sont gardées, les autres écartées et comptées dans `refus`.
 */
export function analyserChoixTri(
  brut: unknown,
  cadre: CadreTri,
): Result<{ choix: ChoixTri; refus: readonly Refus[] }, "invalid_arguments"> {
  if (typeof brut !== "object" || brut === null || Array.isArray(brut)) {
    return fail("invalid_arguments", "Les arguments doivent être un objet JSON.");
  }
  const args = brut as Record<string, unknown>;
  const refus: Refus[] = [];
  for (const cle of Object.keys(args)) {
    if (!CHAMPS_TRI.includes(cle)) refus.push({ champ: "inconnu", motif: "champ_inconnu" });
  }
  const { vocabulaire, carte } = cadre;

  // Étiquettes : ids du board, sans doublon, 5 au plus ; celles déjà posées sont sans effet.
  const etiquettes: Etiquette[] = [];
  const brutes = args["labelIds"];
  if (brutes !== undefined && brutes !== null && !Array.isArray(brutes)) {
    refus.push({ champ: "labelIds", motif: "format" });
  }
  for (const valeur of Array.isArray(brutes) ? brutes : []) {
    const etiquette = estEntier(valeur) ? vocabulaire.etiquettes.find((e) => e.id === valeur) : undefined;
    if (!etiquette) {
      refus.push({ champ: "labelIds", motif: estEntier(valeur) ? "hors_liste" : "format" });
    } else if (etiquettes.some((e) => e.id === etiquette.id)) {
      continue;
    } else if (etiquettes.length >= ETIQUETTES_MAX) {
      refus.push({ champ: "labelIds", motif: "trop_nombreux" });
    } else {
      etiquettes.push(etiquette);
    }
  }

  // Priorité : une priorité du board, ou null.
  let priorite: Priorite | null = null;
  const prioriteBrute = args["priorityId"];
  if (prioriteBrute !== undefined && prioriteBrute !== null) {
    const trouvee = estEntier(prioriteBrute)
      ? vocabulaire.priorites.find((p) => p.id === prioriteBrute)
      : undefined;
    if (trouvee) priorite = trouvee;
    else refus.push({ champ: "priorityId", motif: estEntier(prioriteBrute) ? "hors_liste" : "format" });
  }

  // Liste : une liste du board, autre que la liste surveillée et que la liste actuelle.
  let liste: Liste | null = null;
  const listeBrute = args["listId"];
  if (listeBrute !== undefined && listeBrute !== null) {
    const trouvee = estEntier(listeBrute) ? vocabulaire.listes.find((l) => l.id === listeBrute) : undefined;
    if (!trouvee) {
      refus.push({ champ: "listId", motif: estEntier(listeBrute) ? "hors_liste" : "format" });
    } else if (trouvee.id === cadre.listeSurveilleeId || trouvee.id === carte.listId) {
      refus.push({ champ: "listId", motif: "sans_effet" });
    } else {
      liste = trouvee;
    }
  }

  // Doublons : uniquement parmi les candidats chargés par le code (même board).
  const doublonIds: number[] = [];
  const doublonsBruts = args["duplicateIds"];
  if (doublonsBruts !== undefined && doublonsBruts !== null && !Array.isArray(doublonsBruts)) {
    refus.push({ champ: "duplicateIds", motif: "format" });
  }
  for (const valeur of Array.isArray(doublonsBruts) ? doublonsBruts : []) {
    if (estEntier(valeur) && valeur !== carte.id && cadre.candidatsDoublons.includes(valeur)) {
      if (!doublonIds.includes(valeur)) doublonIds.push(valeur);
    } else {
      refus.push({ champ: "duplicateIds", motif: estEntier(valeur) ? "hors_liste" : "format" });
    }
  }

  // Informations manquantes : codes fermés.
  const manquants: CodeManquant[] = [];
  const manquantsBruts = args["missing"];
  for (const valeur of Array.isArray(manquantsBruts) ? manquantsBruts : []) {
    const code = CODES_MANQUANTS.find((c) => c === valeur);
    if (code && !manquants.includes(code)) manquants.push(code);
    else if (!code) refus.push({ champ: "missing", motif: "hors_liste" });
  }

  // Confiance : « faible » par défaut (dans le doute, ne range pas).
  const confianceBrute = args["confidence"];
  const confiance: Confiance = confianceBrute === "haute" ? "haute" : "faible";
  if (confianceBrute !== undefined && confianceBrute !== "haute" && confianceBrute !== "faible") {
    refus.push({ champ: "confidence", motif: "hors_liste" });
  }

  return ok({
    choix: {
      etiquettes,
      priorite,
      liste,
      doublonIds,
      manquants,
      confiance,
      raison: nettoyerRaison(args["reason"]),
    },
    refus,
  });
}
