/**
 * Lectures et écritures d'Orqea dont Tamis a besoin, sur le client du socle
 * (`OrqeaClient` de `@pod/core`) et ses routes du catalogue `ORQEA_ROUTES` :
 *
 * - lectures par le lecteur des outils (`OrqeaReader`, routes `tool: true`) :
 *   `listBoards`, `getTask`, `listLists`, `listLabels`, `listPriorities`, `searchTasks`,
 *   et `listListTasks` pour le rattrapage horaire (lue par le pipeline seulement : aucun
 *   outil ne l'expose au modèle) ;
 * - écritures déléguées d'`apply_triage` par l'écrivain du socle (`OrqeaWriter`), sur
 *   les seules routes `delegatedWrite: true` : `addTaskLabel`, `setTaskPriority`, `moveTask`.
 *
 * Les réponses sont lues avec les normaliseurs du socle (`../normalize.ts`), tolérants
 * au nommage tant que les routes `/api/mcp` sont « à confirmer contre workRoutes.js ».
 * Le contrat attendu d'Orqea est décrit dans `agents/tamis/ORQEA_CONTRAT.md`.
 */
import { OrqeaError, type OrqeaReader, type OrqeaWriter, type RouteParams, type ToolRouteKey } from "@pod/core";
import { asList, bool, boardRows, isEncrypted, isRecord, isoDate, pick, str, taskRows, type Raw } from "../normalize.ts";
import { fail, ok, type Result } from "./resultat.ts";

// ---------------------------------------------------------------------------
// Types du domaine (camelCase), lus depuis le JSON d'Orqea (snake_case)
// ---------------------------------------------------------------------------

/** Auteur d'une carte tel qu'Orqea le décrit (`created_by`), chaîne causale comprise. */
export interface ActeurOrqea {
  readonly type: "user" | "agent" | "system";
  readonly userId?: string;
  readonly agentId?: string;
  /** Agents par lesquels l'action est passée (une règle déclenchée par Tamis porte `["tamis"]`). */
  readonly via?: readonly string[];
}

export interface Board {
  readonly id: number;
  /** `null` pour un board chiffré : son titre n'entre pas dans le Pod. */
  readonly titre: string | null;
  readonly chiffre: boolean;
}

export interface Liste {
  readonly id: number;
  readonly boardId: number;
  readonly titre: string;
  readonly position: number;
}

export interface Etiquette {
  readonly id: number;
  readonly boardId: number;
  readonly titre: string;
}

export interface Priorite {
  readonly id: number;
  readonly boardId: number;
  readonly titre: string;
  /** 1 = la plus urgente. */
  readonly rang: number;
}

export interface Carte {
  readonly id: number;
  readonly boardId: number;
  readonly listId: number;
  readonly titre: string;
  readonly description: string;
  readonly etiquetteIds: readonly number[];
  readonly prioriteId: number | null;
  readonly revision: number;
  readonly source: string;
  readonly creeeLe: string;
  readonly archivee: boolean;
  readonly auteur: ActeurOrqea | null;
}

export interface CarteTrouvee {
  readonly id: number;
  readonly boardId: number;
  readonly listId: number;
  readonly titre: string;
}

export interface CarteDeListe {
  readonly id: number;
  readonly boardId: number;
  readonly listId: number;
  readonly revision: number;
  readonly source: string;
  readonly creeeLe: string;
  readonly auteur: ActeurOrqea | null;
}

export type ErreurLecture = "not_found" | "unauthorized" | "unavailable" | "reponse_invalide";
export type ErreurEcriture = ErreurLecture | "conflict";

// ---------------------------------------------------------------------------
// Lecture défensive du JSON d'Orqea
// ---------------------------------------------------------------------------

/** Identifiant entier d'Orqea (nombre, ou chaîne de chiffres). */
export function entier(valeur: unknown): number | undefined {
  if (typeof valeur === "number" && Number.isSafeInteger(valeur)) return valeur;
  if (typeof valeur === "string" && /^\d{1,15}$/.test(valeur)) return Number(valeur);
  return undefined;
}

function ids(valeur: unknown): number[] {
  if (!Array.isArray(valeur)) return [];
  const sortie: number[] = [];
  for (const v of valeur) {
    const n = entier(isRecord(v) ? pick(v, "id", "label_id") : v);
    if (n !== undefined && !sortie.includes(n)) sortie.push(n);
  }
  return sortie;
}

export function lireActeur(valeur: unknown): ActeurOrqea | null {
  if (!isRecord(valeur)) return null;
  const type = valeur["type"];
  if (type !== "user" && type !== "agent" && type !== "system") return null;
  const userId = str(pick(valeur, "user_id", "userId"));
  const agentId = str(pick(valeur, "agent_id", "agentId"));
  const via = Array.isArray(valeur["via"]) ? valeur["via"].filter((v): v is string => typeof v === "string") : undefined;
  return {
    type,
    ...(userId !== null ? { userId } : {}),
    ...(agentId !== null ? { agentId } : {}),
    ...(via !== undefined ? { via } : {}),
  };
}

function lireBoardJson(r: Raw): Board | undefined {
  const id = entier(pick(r, "id", "board_id", "boardId"));
  if (id === undefined) return undefined;
  const chiffre = isEncrypted(r);
  return { id, titre: chiffre ? null : (str(pick(r, "title", "name")) ?? ""), chiffre };
}

function lireListeJson(r: Raw, boardId: number): Liste | undefined {
  const id = entier(pick(r, "id", "list_id", "listId"));
  const titre = str(pick(r, "title", "name"));
  if (id === undefined || titre === null || bool(pick(r, "archived", "is_archived"))) return undefined;
  return { id, boardId: entier(pick(r, "board_id", "boardId")) ?? boardId, titre, position: entier(pick(r, "position", "pos", "order")) ?? 0 };
}

function lireEtiquetteJson(r: Raw, boardId: number): Etiquette | undefined {
  const id = entier(pick(r, "id", "label_id", "labelId"));
  const titre = str(pick(r, "title", "name"));
  if (id === undefined || titre === null) return undefined;
  return { id, boardId: entier(pick(r, "board_id", "boardId")) ?? boardId, titre };
}

function lirePrioriteJson(r: Raw, boardId: number): Priorite | undefined {
  const id = entier(pick(r, "id", "priority_id", "priorityId"));
  const titre = str(pick(r, "title", "name"));
  if (id === undefined || titre === null) return undefined;
  return { id, boardId: entier(pick(r, "board_id", "boardId")) ?? boardId, titre, rang: entier(pick(r, "rank", "position", "order")) ?? 99 };
}

function lireCarteJson(r: Raw): Carte | undefined {
  const id = entier(pick(r, "id", "card_id", "task_id"));
  const boardId = entier(pick(r, "board_id", "boardId", "board.id"));
  const listId = entier(pick(r, "list_id", "listId", "list.id"));
  if (id === undefined || boardId === undefined || listId === undefined) return undefined;
  const etiquettes = pick(r, "label_ids", "labelIds") ?? pick(r, "labels");
  return {
    id,
    boardId,
    listId,
    titre: str(pick(r, "title", "name")) ?? "",
    description: str(pick(r, "description")) ?? "",
    etiquetteIds: ids(etiquettes),
    prioriteId: entier(pick(r, "priority_id", "priorityId", "priority.id")) ?? null,
    revision: entier(pick(r, "revision", "version")) ?? 0,
    source: str(pick(r, "source", "origin")) ?? "inconnue",
    creeeLe: isoDate(pick(r, "created_at", "createdAt")) ?? "",
    archivee: bool(pick(r, "archived", "is_archived")),
    auteur: lireActeur(pick(r, "created_by", "createdBy")),
  };
}

function lireCarteTrouveeJson(r: Raw): CarteTrouvee | undefined {
  const id = entier(pick(r, "id", "card_id", "task_id"));
  const boardId = entier(pick(r, "board_id", "boardId", "board.id"));
  const listId = entier(pick(r, "list_id", "listId", "list.id"));
  if (id === undefined || boardId === undefined || listId === undefined) return undefined;
  return { id, boardId, listId, titre: str(pick(r, "title", "name")) ?? "" };
}

function lireCarteDeListeJson(r: Raw): CarteDeListe | undefined {
  const carte = lireCarteJson(r);
  if (!carte) return undefined;
  return {
    id: carte.id,
    boardId: carte.boardId,
    listId: carte.listId,
    revision: carte.revision,
    source: carte.source,
    creeeLe: carte.creeeLe,
    auteur: carte.auteur,
  };
}

/** Erreur du client du socle → erreur de Tamis. Un bug (paramètre hors catalogue…) n'est pas masqué. */
export function versErreurOrqea(erreur: unknown): ErreurEcriture {
  if (erreur instanceof OrqeaError) {
    if (erreur.code === "not_found") return "not_found";
    if (erreur.isAuthFailure) return "unauthorized";
    if (erreur.status === 409 || erreur.status === 412) return "conflict";
    return "unavailable";
  }
  if (erreur instanceof Error && (erreur.name === "AbortError" || erreur.name === "TimeoutError")) return "unavailable";
  throw erreur;
}

async function lire(lecteur: OrqeaReader, route: ToolRouteKey, params?: RouteParams): Promise<Result<unknown, ErreurLecture>> {
  try {
    return ok(await lecteur.get(route, params));
  } catch (erreur) {
    const code = versErreurOrqea(erreur);
    return fail(code === "conflict" ? "unavailable" : code);
  }
}

/** Le corps dit-il qu'il s'agit d'un board chiffré (en tête de réponse ou sur la ressource) ? */
function corpsChiffre(corps: unknown): boolean {
  if (!isRecord(corps)) return false;
  return isEncrypted(corps) || (isRecord(corps["board"]) && isEncrypted(corps["board"]));
}

// ---------------------------------------------------------------------------
// Lectures
// ---------------------------------------------------------------------------

/**
 * Les boards demandés parmi ceux de l'utilisateur (owner ou membre), chiffrés compris mais
 * marqués et sans titre. `listBoards` est la seule lecture de Tamis qui ne vise pas un board :
 * elle est bornée ici, à la lecture même, aux ids demandés (le board de la délégation et ses
 * boards de routage). Les autres boards de l'utilisateur ne sortent jamais de cette fonction.
 */
export async function lireBoardsParmi(lecteur: OrqeaReader, ids: readonly number[]): Promise<Result<Board[], ErreurLecture>> {
  const demandes = new Set(ids);
  if (demandes.size === 0) return ok([]);
  const lu = await lire(lecteur, "listBoards");
  if (!lu.ok) return lu;
  const boards: Board[] = [];
  for (const brut of boardRows(lu.data)) {
    const board = lireBoardJson(brut);
    if (board && demandes.has(board.id) && !boards.some((b) => b.id === board.id)) boards.push(board);
  }
  return ok(boards);
}

export async function lireBoard(lecteur: OrqeaReader, boardId: number): Promise<Result<Board, ErreurLecture>> {
  const boards = await lireBoardsParmi(lecteur, [boardId]);
  if (!boards.ok) return boards;
  const board = boards.data.find((b) => b.id === boardId);
  return board ? ok(board) : fail("not_found");
}

/** Une carte d'un board chiffré n'est jamais lue : elle vaut « introuvable » (SEC-13). */
export async function lireCarte(lecteur: OrqeaReader, cardId: number): Promise<Result<Carte, ErreurLecture>> {
  const lu = await lire(lecteur, "getTask", { taskId: cardId });
  if (!lu.ok) return lu;
  const corps = lu.data;
  const brut = isRecord(corps) && isRecord(corps["task"]) ? corps["task"] : isRecord(corps) && isRecord(corps["card"]) ? corps["card"] : corps;
  if (!isRecord(brut)) return fail("reponse_invalide");
  if (corpsChiffre(corps) || isEncrypted(brut)) return fail("not_found");
  const carte = lireCarteJson(brut);
  return carte ? ok(carte) : fail("reponse_invalide");
}

async function vocabulaire<T>(
  lecteur: OrqeaReader,
  route: "listLists" | "listLabels" | "listPriorities",
  cle: string,
  boardId: number,
  lireUn: (r: Raw, boardId: number) => T | undefined,
): Promise<Result<T[], ErreurLecture>> {
  const lu = await lire(lecteur, route, { boardId });
  if (!lu.ok) return lu;
  if (corpsChiffre(lu.data)) return fail("not_found");
  return ok(asList(lu.data, cle).map((r) => lireUn(r, boardId)).filter((x): x is T => x !== undefined));
}

export function lireListes(lecteur: OrqeaReader, boardId: number): Promise<Result<Liste[], ErreurLecture>> {
  return vocabulaire(lecteur, "listLists", "lists", boardId, lireListeJson);
}

export function lireEtiquettes(lecteur: OrqeaReader, boardId: number): Promise<Result<Etiquette[], ErreurLecture>> {
  return vocabulaire(lecteur, "listLabels", "labels", boardId, lireEtiquetteJson);
}

export function lirePriorites(lecteur: OrqeaReader, boardId: number): Promise<Result<Priorite[], ErreurLecture>> {
  return vocabulaire(lecteur, "listPriorities", "priorities", boardId, lirePrioriteJson);
}

/**
 * Recherche bornée à un board : le filtre `board_id` part dans la requête (Orqea
 * filtre lui-même), et tout résultat d'un autre board ou d'un board chiffré est
 * rejeté ici quand même.
 */
export async function rechercherDansBoard(
  lecteur: OrqeaReader,
  boardId: number,
  requete: string,
  limite: number,
): Promise<Result<{ cartes: CarteTrouvee[]; rejetees: number }, ErreurLecture>> {
  const lu = await lire(lecteur, "searchTasks", { q: requete, board_id: boardId, limit: limite });
  if (!lu.ok) return lu;
  const lignes = taskRows(lu.data, "tasks", "cards", "results");
  const trouvees = lignes
    .filter((r) => !isEncrypted(r))
    .map(lireCarteTrouveeJson)
    .filter((c): c is CarteTrouvee => c !== undefined);
  const cartes = trouvees.filter((carte) => carte.boardId === boardId);
  return ok({ cartes: cartes.slice(0, limite), rejetees: lignes.length - cartes.length });
}

/**
 * Cartes d'une liste créées depuis une date (rattrapage horaire), par le lecteur GET du
 * socle (`listListTasks`). Aucun outil ne l'expose : seul le pipeline la lit, avec le
 * contexte de la délégation.
 */
export async function lireCartesDeListe(
  lecteur: OrqeaReader,
  listId: number,
  creeesApres: string | undefined,
  limite: number,
): Promise<Result<CarteDeListe[], ErreurLecture>> {
  const lu = await lire(lecteur, "listListTasks", { listId, created_after: creeesApres, limit: limite });
  if (!lu.ok) return lu;
  if (corpsChiffre(lu.data)) return fail("not_found");
  return ok(
    asList(lu.data, "tasks", "cards")
      .filter((r) => !isEncrypted(r))
      .map(lireCarteDeListeJson)
      .filter((c): c is CarteDeListe => c !== undefined),
  );
}

// ---------------------------------------------------------------------------
// Écritures déléguées (apply_triage) : chacune porte la révision attendue
// ---------------------------------------------------------------------------

function revisionApresEcriture(corps: unknown): Result<number, ErreurEcriture> {
  const brut = isRecord(corps) && isRecord(corps["task"]) ? corps["task"] : isRecord(corps) && isRecord(corps["card"]) ? corps["card"] : corps;
  const revision = isRecord(brut) ? entier(pick(brut, "revision", "version")) : undefined;
  return revision === undefined ? fail("reponse_invalide") : ok(revision);
}

async function ecrire(
  ecrivain: OrqeaWriter,
  route: "addTaskLabel" | "setTaskPriority" | "moveTask",
  cardId: number,
  corps: Record<string, unknown>,
): Promise<Result<number, ErreurEcriture>> {
  try {
    return revisionApresEcriture(await ecrivain.post(route, { taskId: cardId }, corps));
  } catch (erreur) {
    return fail(versErreurOrqea(erreur));
  }
}

export function ajouterEtiquette(ecrivain: OrqeaWriter, cardId: number, labelId: number, revision: number) {
  return ecrire(ecrivain, "addTaskLabel", cardId, { label_id: labelId, expected_revision: revision });
}

export function definirPriorite(ecrivain: OrqeaWriter, cardId: number, priorityId: number, revision: number) {
  return ecrire(ecrivain, "setTaskPriority", cardId, { priority_id: priorityId, expected_revision: revision });
}

export function deplacerDansBoard(ecrivain: OrqeaWriter, cardId: number, listId: number, revision: number) {
  return ecrire(ecrivain, "moveTask", cardId, { list_id: listId, expected_revision: revision });
}
