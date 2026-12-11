/**
 * Lectures du pipeline de Tamis : le CODE, pas le modèle, charge la carte, le
 * vocabulaire du board et les candidats doublons avant l'appel au modèle. Ce ne sont
 * pas des outils exposés au modèle (il n'en a aucun de lecture) : ce sont des
 * fonctions sur le lecteur GET du socle (`OrqeaReader`, routes `tool: true` du
 * catalogue), liées au jeton de la délégation qu'elles ne voient jamais.
 *
 * Les outils de lecture partagés du socle (`get_task`, `list_lists`…) rendent des
 * formes normalisées pour un modèle, sans révision ni ids d'étiquettes ou de
 * priorité : Tamis lit donc les mêmes routes, avec ses propres lecteurs défensifs.
 *
 * Chaque lecture est bornée à une `PorteeLecture`, créée par `preparerPorteeLecture`
 * après vérification du board (accessible, non chiffré). Toute ressource hors de
 * cette portée donne `not_found`, avant même d'interroger Orqea.
 */
import type { OrqeaReader } from "@pod/core";
import type { Board, Carte, CarteTrouvee, ErreurLecture, Etiquette, Liste, Priorite } from "./orqea.ts";
import { lireBoardsParmi, lireCarte, lireEtiquettes, lireListes, lirePriorites, rechercherDansBoard } from "./orqea.ts";
import { fail, ok, type Result } from "./resultat.ts";

const marque: unique symbol = Symbol("PorteeLecture");

export interface PorteeLecture {
  readonly [marque]: true;
  /** Board de la carte : seul board dont on lit le contenu. */
  readonly boardId: number;
  readonly board: Board;
  /** Boards de routage vérifiés (accessibles, non chiffrés) : seules leurs listes peuvent être lues. */
  readonly boardsRoutage: readonly number[];
  readonly routage: readonly Board[];
}

export type ErreurPortee = "not_found" | "board_chiffre" | "unauthorized" | "unavailable";

function versErreurPortee(erreur: ErreurLecture): ErreurPortee {
  if (erreur === "not_found" || erreur === "unauthorized") return erreur;
  return "unavailable";
}

function verifierDans(boards: readonly Board[], boardId: number): Result<Board, ErreurPortee> {
  const board = boards.find((b) => b.id === boardId);
  if (!board) return fail("not_found", "Board introuvable.");
  if (board.chiffre) return fail("board_chiffre", "Board chiffré : Tamis n'y lit rien.");
  return ok(board);
}

/** Vérifie un board avant d'y lire quoi que ce soit (SEC-13). */
export async function verifierBoard(lecteur: OrqeaReader, boardId: number): Promise<Result<Board, ErreurPortee>> {
  const boards = await lireBoardsParmi(lecteur, [boardId]);
  if (!boards.ok) return fail(versErreurPortee(boards.error));
  return verifierDans(boards.data, boardId);
}

/** Une seule lecture des boards de l'utilisateur vérifie le board de la carte et les boards de routage. */
export async function preparerPorteeLecture(
  lecteur: OrqeaReader,
  boardId: number,
  boardsRoutage: readonly number[] = [],
): Promise<Result<PorteeLecture, ErreurPortee>> {
  const boards = await lireBoardsParmi(lecteur, [boardId, ...boardsRoutage]);
  if (!boards.ok) return fail(versErreurPortee(boards.error));
  const board = verifierDans(boards.data, boardId);
  if (!board.ok) return board;
  const routage: Board[] = [];
  for (const id of boardsRoutage) {
    if (id === boardId || routage.some((b) => b.id === id)) continue;
    const cible = verifierDans(boards.data, id);
    if (cible.ok) routage.push(cible.data);
  }
  return ok(
    Object.freeze({
      [marque]: true as const,
      boardId,
      board: board.data,
      boardsRoutage: Object.freeze(routage.map((b) => b.id)),
      routage: Object.freeze(routage),
    }),
  );
}

/** La carte entrante ; une carte d'un autre board, même accessible à l'utilisateur, est hors portée. */
export async function lireCarteDansPortee(
  portee: PorteeLecture,
  lecteur: OrqeaReader,
  cardId: number,
): Promise<Result<Carte, ErreurLecture>> {
  const carte = await lireCarte(lecteur, cardId);
  if (!carte.ok) return carte;
  return carte.data.boardId === portee.boardId ? carte : fail("not_found");
}

type Lecture<T> = (lecteur: OrqeaReader, boardId: number) => Promise<Result<T[], ErreurLecture>>;

function lireVocabulaireDansPortee<T extends { boardId: number }>(lire: Lecture<T>, boardsAutorises: (p: PorteeLecture) => readonly number[]) {
  return async (portee: PorteeLecture, lecteur: OrqeaReader, boardId: number): Promise<Result<T[], ErreurLecture>> => {
    if (!boardsAutorises(portee).includes(boardId)) return fail("not_found");
    const lu = await lire(lecteur, boardId);
    if (!lu.ok) return lu;
    return ok(lu.data.filter((element) => element.boardId === boardId));
  };
}

/** Listes du board de la carte, ou d'un board de routage vérifié. */
export const lireListesDansPortee = lireVocabulaireDansPortee<Liste>(lireListes, (p) => [p.boardId, ...p.boardsRoutage]);
/** Étiquettes du board de la carte seulement. */
export const lireEtiquettesDansPortee = lireVocabulaireDansPortee<Etiquette>(lireEtiquettes, (p) => [p.boardId]);
/** Priorités du board de la carte seulement. */
export const lirePrioritesDansPortee = lireVocabulaireDansPortee<Priorite>(lirePriorites, (p) => [p.boardId]);

export const DOUBLONS_MAX = 8;
/**
 * La carte triée est elle-même dans le board et sort souvent en tête de la
 * recherche : on demande une place de plus pour garder `DOUBLONS_MAX` candidats
 * une fois la carte écartée par le pipeline.
 */
export const RECHERCHE_MAX = DOUBLONS_MAX + 1;

/**
 * Recherche de doublons, bornée au board de la carte : le filtre part dans la
 * requête à Orqea, et tout résultat d'un autre board est rejeté en plus.
 */
export async function chercherDoublons(
  portee: PorteeLecture,
  lecteur: OrqeaReader,
  requete: string,
): Promise<Result<CarteTrouvee[], ErreurLecture>> {
  const texte = requete.trim();
  if (texte.length < 2) return ok([]);
  const trouvees = await rechercherDansBoard(lecteur, portee.boardId, texte.slice(0, 200), RECHERCHE_MAX);
  if (!trouvees.ok) return trouvees;
  return ok(trouvees.data.cartes.filter((carte) => carte.boardId === portee.boardId));
}
