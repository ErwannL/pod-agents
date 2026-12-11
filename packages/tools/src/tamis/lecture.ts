/**
 * Outils de lecture de Tamis. Ils sont appelés par le pipeline (le code), pas par
 * le modèle, mais restent de vrais outils : même déclaration, même garde d'accès,
 * mêmes tests de cloisonnement que s'ils étaient exposés.
 *
 * Chaque outil est borné à une `PorteeLecture`, créée par `preparerPorteeLecture`
 * après vérification du board (accessible, non chiffré). Toute ressource hors de
 * cette portée donne `not_found`, avant même d'interroger Orqea.
 *
 * Quand `packages/tools` existera, `get_task`, `list_lists`, `list_labels` et
 * `list_priorities` seront ceux du socle enveloppés par la portée ; `search_tasks`
 * garde sa variante bornée au board, propre à Tamis.
 */
import type { Result, ToolDeclaration, ToolEnv, ToolErrorCode, ToolResult, UserContext, OrqeaClient } from "../../../../agents/tamis/src/socle.js";
import { checkToolAccess, fail, ok } from "../../../../agents/tamis/src/socle.js";
import type { Board, Carte, CarteTrouvee, ErreurLecture, Etiquette, Liste, Priorite } from "./orqea.js";
import { lireBoard, lireCarte, lireEtiquettes, lireListes, lirePriorites, rechercherDansBoard } from "./orqea.js";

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

/** Vérifie un board avant d'y lire quoi que ce soit (SEC-13). */
export async function verifierBoard(
  orqea: OrqeaClient,
  ctx: UserContext,
  boardId: number,
): Promise<Result<Board, ErreurPortee>> {
  const board = await lireBoard(orqea, ctx, boardId);
  if (!board.ok) return fail(versErreurPortee(board.error));
  if (board.data.chiffre) return fail("board_chiffre", "Board chiffré : Tamis n'y lit rien.");
  return board;
}

export async function preparerPorteeLecture(
  orqea: OrqeaClient,
  ctx: UserContext,
  boardId: number,
  boardsRoutage: readonly number[] = [],
): Promise<Result<PorteeLecture, ErreurPortee>> {
  const board = await verifierBoard(orqea, ctx, boardId);
  if (!board.ok) return board;
  const routage: Board[] = [];
  for (const id of boardsRoutage) {
    if (id === boardId || routage.some((b) => b.id === id)) continue;
    const cible = await verifierBoard(orqea, ctx, id);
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

function versErreurPortee(erreur: ErreurLecture): ErreurPortee {
  if (erreur === "not_found" || erreur === "unauthorized") return erreur;
  return "unavailable";
}

export function versErreurOutil(erreur: ErreurLecture): ToolErrorCode {
  if (erreur === "not_found") return "not_found";
  if (erreur === "unauthorized") return "unauthorized";
  if (erreur === "conflict") return "conflict";
  return "unavailable";
}

function introuvable(): Echec {
  return fail("not_found", "Ressource introuvable.");
}

function lireEntier(args: unknown, cle: string): number | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const valeur = (args as Record<string, unknown>)[cle];
  return typeof valeur === "number" && Number.isInteger(valeur) && valeur > 0 ? valeur : undefined;
}

type Echec = { readonly ok: false; readonly error: ToolErrorCode; readonly message?: string };

function garde(nom: string, env: ToolEnv): Echec | undefined {
  const acces = checkToolAccess({ name: nom, level: "read" }, env.ctx);
  return acces.ok ? undefined : fail("not_allowed", acces.message ?? "Outil non autorisé.");
}

const schemaBoard = {
  type: "object",
  additionalProperties: false,
  required: ["boardId"],
  properties: { boardId: { type: "integer", description: "Board de la carte triée." } },
} as const;

export function outilGetTask(portee: PorteeLecture): ToolDeclaration<Carte> {
  return {
    name: "get_task",
    description: "La carte entrante : titre, description, étiquettes, priorité, révision.",
    level: "read",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["taskId"],
      properties: { taskId: { type: "integer", description: "Identifiant de la carte." } },
    },
    async handler(args, env) {
      const refus = garde("get_task", env);
      if (refus) return refus;
      const taskId = lireEntier(args, "taskId");
      if (taskId === undefined) return fail("invalid_arguments", "taskId doit être un entier positif.");
      const carte = await lireCarte(env.orqea, env.ctx, taskId);
      if (!carte.ok) return fail(versErreurOutil(carte.error));
      // Une carte d'un autre board, même accessible à l'utilisateur, est hors portée.
      if (carte.data.boardId !== portee.boardId) return introuvable();
      return ok(carte.data);
    },
  };
}

function outilVocabulaire<T extends { boardId: number }>(
  nom: "list_lists" | "list_labels" | "list_priorities",
  description: string,
  boardsAutorises: (portee: PorteeLecture) => readonly number[],
  lire: (orqea: OrqeaClient, ctx: UserContext, boardId: number) => Promise<Result<T[], ErreurLecture>>,
) {
  return (portee: PorteeLecture): ToolDeclaration<T[]> => ({
    name: nom,
    description,
    level: "read",
    schema: schemaBoard,
    async handler(args, env) {
      const refus = garde(nom, env);
      if (refus) return refus;
      const boardId = lireEntier(args, "boardId");
      if (boardId === undefined) return fail("invalid_arguments", "boardId doit être un entier positif.");
      if (!boardsAutorises(portee).includes(boardId)) return introuvable();
      const lu = await lire(env.orqea, env.ctx, boardId);
      if (!lu.ok) return fail(versErreurOutil(lu.error));
      return ok(lu.data.filter((element) => element.boardId === boardId));
    },
  });
}

export const outilListLists = outilVocabulaire<Liste>(
  "list_lists",
  "Listes du board, dans l'ordre.",
  (p) => [p.boardId, ...p.boardsRoutage],
  lireListes,
);

export const outilListLabels = outilVocabulaire<Etiquette>(
  "list_labels",
  "Étiquettes du board.",
  (p) => [p.boardId],
  lireEtiquettes,
);

export const outilListPriorities = outilVocabulaire<Priorite>(
  "list_priorities",
  "Priorités du board, de la plus urgente à la moins urgente.",
  (p) => [p.boardId],
  lirePriorites,
);

export const DOUBLONS_MAX = 8;
/**
 * La carte triée est elle-même dans le board et sort souvent en tête de la
 * recherche : on demande une place de plus pour garder `DOUBLONS_MAX` candidats
 * une fois la carte écartée par le pipeline.
 */
export const RECHERCHE_MAX = DOUBLONS_MAX + 1;

/**
 * Recherche de doublons, bornée au board de la carte : `boardId` est obligatoire et
 * doit être celui de la portée ; le filtre part dans la requête à Orqea, et tout
 * résultat d'un autre board est rejeté en plus (ceinture et bretelles).
 */
export function outilSearchTasks(portee: PorteeLecture): ToolDeclaration<CarteTrouvee[]> {
  return {
    name: "search_tasks",
    description: "Cartes proches dans le board de la carte (doublons), jamais ailleurs.",
    level: "read",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["boardId", "query"],
      properties: {
        boardId: { type: "integer", description: "Board de la carte triée (obligatoire)." },
        query: { type: "string", minLength: 1, maxLength: 200 },
      },
    },
    async handler(args, env) {
      const refus = garde("search_tasks", env);
      if (refus) return refus;
      const boardId = lireEntier(args, "boardId");
      const query = typeof args === "object" && args !== null ? (args as Record<string, unknown>)["query"] : undefined;
      if (boardId === undefined || typeof query !== "string" || query.trim() === "" || query.length > 200) {
        return fail("invalid_arguments", "boardId (entier) et query (texte) sont obligatoires.");
      }
      if (boardId !== portee.boardId) return ok([]);
      const trouvees = await rechercherDansBoard(env.orqea, env.ctx, portee.boardId, query, RECHERCHE_MAX);
      if (!trouvees.ok) return fail(versErreurOutil(trouvees.error));
      return ok(trouvees.data.cartes.filter((carte) => carte.boardId === portee.boardId));
    },
  };
}

export function outilsLectureTamis(portee: PorteeLecture): ToolDeclaration[] {
  return [
    outilGetTask(portee),
    outilListLists(portee),
    outilListLabels(portee),
    outilListPriorities(portee),
    outilSearchTasks(portee),
  ] as ToolDeclaration[];
}
