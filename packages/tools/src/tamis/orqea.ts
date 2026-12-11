/**
 * Accès typé aux routes d'Orqea dont Tamis a besoin.
 *
 * Toutes les routes sont regroupées ici : si `workRoutes.js` les nomme autrement,
 * c'est le seul endroit à corriger. Le contrat attendu est décrit dans
 * `agents/tamis/ORQEA_CONTRAT.md`.
 *
 * - `ROUTES_POD` : routes de travail (`/api/mcp/...`) appelées par le Pod avec le
 *   jeton `pod` (lectures, et écritures déléguées d'`apply_triage`).
 * - `ROUTES_FRONT` : routes appelées par le front avec la session de l'utilisateur,
 *   quand il accepte une proposition.
 */
import type {
  EventActor,
  OrqeaClient,
  OrqeaError,
  OrqeaResponse,
  Result,
  UserContext,
} from "../../../../agents/tamis/src/socle.js";
import { fail, ok } from "../../../../agents/tamis/src/socle.js";

/** Délai borné d'un appel à Orqea (le cahier commun exige des délais bornés). */
export const DELAI_ORQEA_MS = 3_000;

export const ROUTES_POD = {
  board: (boardId: number) => `/api/mcp/boards/${boardId}`,
  carte: (cardId: number) => `/api/mcp/cards/${cardId}`,
  listes: (boardId: number) => `/api/mcp/boards/${boardId}/lists`,
  etiquettes: (boardId: number) => `/api/mcp/boards/${boardId}/labels`,
  priorites: (boardId: number) => `/api/mcp/boards/${boardId}/priorities`,
  recherche: () => `/api/mcp/cards/search`,
  cartesDeListe: (listId: number) => `/api/mcp/lists/${listId}/cards`,
  ajouterEtiquette: (cardId: number) => `/api/mcp/cards/${cardId}/labels`,
  priorite: (cardId: number) => `/api/mcp/cards/${cardId}/priority`,
  deplacer: (cardId: number) => `/api/mcp/cards/${cardId}/move`,
} as const;

export const ROUTES_FRONT = {
  etiquettes: (cardId: number) => `/api/cards/${cardId}/labels`,
  etiquette: (cardId: number, labelId: number) => `/api/cards/${cardId}/labels/${labelId}`,
  carte: (cardId: number) => `/api/cards/${cardId}`,
  deplacer: (cardId: number) => `/api/cards/${cardId}/move`,
  commentaires: (cardId: number) => `/api/cards/${cardId}/comments`,
  changerDeBoard: (cardId: number) => `/api/cards/${cardId}/move-board`,
} as const;

/**
 * Formes d'appels que Tamis a le droit de proposer au front. Tout autre appel
 * (suppression de carte, archivage, route générique…) est refusé à la construction.
 */
export const APPELS_PROPOSABLES: readonly { method: string; motif: RegExp }[] = [
  { method: "POST", motif: /^\/api\/cards\/\d+\/labels$/ },
  { method: "DELETE", motif: /^\/api\/cards\/\d+\/labels\/\d+$/ },
  { method: "PUT", motif: /^\/api\/cards\/\d+$/ },
  { method: "POST", motif: /^\/api\/cards\/\d+\/move$/ },
  { method: "POST", motif: /^\/api\/cards\/\d+\/comments$/ },
  { method: "POST", motif: /^\/api\/cards\/\d+\/move-board$/ },
];

export function estAppelProposable(appel: { method: string; path: string }): boolean {
  return APPELS_PROPOSABLES.some((forme) => forme.method === appel.method && forme.motif.test(appel.path));
}

// ---------------------------------------------------------------------------
// Types du domaine (camelCase), lus depuis le JSON d'Orqea (snake_case)
// ---------------------------------------------------------------------------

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
  readonly auteur: EventActor | null;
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
  readonly auteur: EventActor | null;
}

export type ErreurLecture = OrqeaError | "reponse_invalide";

// ---------------------------------------------------------------------------
// Lecture défensive du JSON d'Orqea
// ---------------------------------------------------------------------------

type Objet = Record<string, unknown>;

function estObjet(valeur: unknown): valeur is Objet {
  return typeof valeur === "object" && valeur !== null && !Array.isArray(valeur);
}

function entier(valeur: unknown): number | undefined {
  return typeof valeur === "number" && Number.isInteger(valeur) ? valeur : undefined;
}

function texte(valeur: unknown): string | undefined {
  return typeof valeur === "string" ? valeur : undefined;
}

function lireActeur(valeur: unknown): EventActor | null {
  if (!estObjet(valeur)) return null;
  const type = valeur["type"];
  if (type !== "user" && type !== "agent" && type !== "system") return null;
  const userId = entier(valeur["user_id"]);
  const agentId = texte(valeur["agent_id"]);
  const via = Array.isArray(valeur["via"])
    ? valeur["via"].filter((v): v is string => typeof v === "string")
    : undefined;
  return {
    type,
    ...(userId !== undefined ? { userId } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
    ...(via !== undefined ? { via } : {}),
  };
}

function lireBoardJson(v: unknown): Board | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  if (id === undefined) return undefined;
  const chiffre = v["encrypted"] === true;
  return { id, titre: chiffre ? null : (texte(v["title"]) ?? ""), chiffre };
}

function lireListeJson(v: unknown, boardId: number): Liste | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  const titre = texte(v["title"]);
  if (id === undefined || titre === undefined) return undefined;
  return { id, boardId: entier(v["board_id"]) ?? boardId, titre, position: entier(v["position"]) ?? 0 };
}

function lireEtiquetteJson(v: unknown, boardId: number): Etiquette | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  const titre = texte(v["title"]);
  if (id === undefined || titre === undefined) return undefined;
  return { id, boardId: entier(v["board_id"]) ?? boardId, titre };
}

function lirePrioriteJson(v: unknown, boardId: number): Priorite | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  const titre = texte(v["title"]);
  if (id === undefined || titre === undefined) return undefined;
  return { id, boardId: entier(v["board_id"]) ?? boardId, titre, rang: entier(v["rank"]) ?? 99 };
}

function lireCarteJson(v: unknown): Carte | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  const boardId = entier(v["board_id"]);
  const listId = entier(v["list_id"]);
  const revision = entier(v["revision"]);
  if (id === undefined || boardId === undefined || listId === undefined || revision === undefined) {
    return undefined;
  }
  const etiquettes = Array.isArray(v["label_ids"])
    ? v["label_ids"].map(entier).filter((x): x is number => x !== undefined)
    : [];
  return {
    id,
    boardId,
    listId,
    titre: texte(v["title"]) ?? "",
    description: texte(v["description"]) ?? "",
    etiquetteIds: etiquettes,
    prioriteId: entier(v["priority_id"]) ?? null,
    revision,
    source: texte(v["source"]) ?? "inconnue",
    creeeLe: texte(v["created_at"]) ?? "",
    archivee: v["archived"] === true,
    auteur: lireActeur(v["created_by"]),
  };
}

function lireCarteTrouveeJson(v: unknown): CarteTrouvee | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  const boardId = entier(v["board_id"]);
  const listId = entier(v["list_id"]);
  if (id === undefined || boardId === undefined || listId === undefined) return undefined;
  return { id, boardId, listId, titre: texte(v["title"]) ?? "" };
}

function lireCarteDeListeJson(v: unknown): CarteDeListe | undefined {
  if (!estObjet(v)) return undefined;
  const id = entier(v["id"]);
  const boardId = entier(v["board_id"]);
  const listId = entier(v["list_id"]);
  const revision = entier(v["revision"]);
  if (id === undefined || boardId === undefined || listId === undefined || revision === undefined) {
    return undefined;
  }
  return {
    id,
    boardId,
    listId,
    revision,
    source: texte(v["source"]) ?? "inconnue",
    creeeLe: texte(v["created_at"]) ?? "",
    auteur: lireActeur(v["created_by"]),
  };
}

function tableau<T>(
  reponse: OrqeaResponse<unknown>,
  cle: string,
  lire: (v: unknown) => T | undefined,
): Result<T[], ErreurLecture> {
  if (!reponse.ok) return fail(reponse.error);
  const brut = estObjet(reponse.data) ? reponse.data[cle] : reponse.data;
  if (!Array.isArray(brut)) return fail("reponse_invalide");
  const sortie: T[] = [];
  for (const element of brut) {
    const lu = lire(element);
    if (lu !== undefined) sortie.push(lu);
  }
  return ok(sortie);
}

function unique<T>(reponse: OrqeaResponse<unknown>, cle: string, lire: (v: unknown) => T | undefined) {
  if (!reponse.ok) return fail(reponse.error);
  const brut = estObjet(reponse.data) && cle in reponse.data ? reponse.data[cle] : reponse.data;
  const lu = lire(brut);
  return lu === undefined ? fail<ErreurLecture>("reponse_invalide") : ok(lu);
}

// ---------------------------------------------------------------------------
// Appels
// ---------------------------------------------------------------------------

export async function lireBoard(orqea: OrqeaClient, ctx: UserContext, boardId: number) {
  const reponse = await orqea.request(ctx, { method: "GET", path: ROUTES_POD.board(boardId), timeoutMs: DELAI_ORQEA_MS });
  return unique(reponse, "board", lireBoardJson);
}

export async function lireCarte(
  orqea: OrqeaClient,
  ctx: UserContext,
  cardId: number,
): Promise<Result<Carte, ErreurLecture>> {
  const reponse = await orqea.request(ctx, { method: "GET", path: ROUTES_POD.carte(cardId), timeoutMs: DELAI_ORQEA_MS });
  return unique(reponse, "card", lireCarteJson);
}

export async function lireListes(orqea: OrqeaClient, ctx: UserContext, boardId: number) {
  const reponse = await orqea.request(ctx, { method: "GET", path: ROUTES_POD.listes(boardId), timeoutMs: DELAI_ORQEA_MS });
  return tableau(reponse, "lists", (v) => lireListeJson(v, boardId));
}

export async function lireEtiquettes(orqea: OrqeaClient, ctx: UserContext, boardId: number) {
  const reponse = await orqea.request(ctx, {
    method: "GET",
    path: ROUTES_POD.etiquettes(boardId),
    timeoutMs: DELAI_ORQEA_MS,
  });
  return tableau(reponse, "labels", (v) => lireEtiquetteJson(v, boardId));
}

export async function lirePriorites(orqea: OrqeaClient, ctx: UserContext, boardId: number) {
  const reponse = await orqea.request(ctx, {
    method: "GET",
    path: ROUTES_POD.priorites(boardId),
    timeoutMs: DELAI_ORQEA_MS,
  });
  return tableau(reponse, "priorities", (v) => lirePrioriteJson(v, boardId));
}

/**
 * Recherche bornée à un board : le filtre `board_id` part dans la requête (Orqea
 * filtre en SQL), et tout résultat d'un autre board est rejeté ici quand même.
 */
export async function rechercherDansBoard(
  orqea: OrqeaClient,
  ctx: UserContext,
  boardId: number,
  requete: string,
  limite: number,
): Promise<Result<{ cartes: CarteTrouvee[]; rejetees: number }, ErreurLecture>> {
  const reponse = await orqea.request(ctx, {
    method: "GET",
    path: ROUTES_POD.recherche(),
    query: { q: requete, board_id: boardId, limit: limite },
    timeoutMs: DELAI_ORQEA_MS,
  });
  const lu = tableau(reponse, "cards", lireCarteTrouveeJson);
  if (!lu.ok) return lu;
  const cartes = lu.data.filter((carte) => carte.boardId === boardId);
  return ok({ cartes: cartes.slice(0, limite), rejetees: lu.data.length - cartes.length });
}

export async function lireCartesDeListe(
  orqea: OrqeaClient,
  ctx: UserContext,
  listId: number,
  creeesApres: string | undefined,
  limite: number,
) {
  const reponse = await orqea.request(ctx, {
    method: "GET",
    path: ROUTES_POD.cartesDeListe(listId),
    query: { created_after: creeesApres, limit: limite },
    timeoutMs: DELAI_ORQEA_MS,
  });
  return tableau(reponse, "cards", lireCarteDeListeJson);
}

export type ErreurEcriture = OrqeaError | "reponse_invalide";

function revisionApresEcriture(reponse: OrqeaResponse<unknown>): Result<number, ErreurEcriture> {
  if (!reponse.ok) return fail(reponse.error);
  const brut = estObjet(reponse.data) && estObjet(reponse.data["card"]) ? reponse.data["card"] : reponse.data;
  const revision = estObjet(brut) ? entier(brut["revision"]) : undefined;
  return revision === undefined ? fail("reponse_invalide") : ok(revision);
}

/** Écritures déléguées : chacune porte la révision attendue (`If-Match`). */
export async function ajouterEtiquette(
  orqea: OrqeaClient,
  ctx: UserContext,
  cardId: number,
  labelId: number,
  revision: number,
) {
  const reponse = await orqea.request(ctx, {
    method: "POST",
    path: ROUTES_POD.ajouterEtiquette(cardId),
    body: { label_id: labelId },
    ifMatchRevision: revision,
    timeoutMs: DELAI_ORQEA_MS,
  });
  return revisionApresEcriture(reponse);
}

export async function definirPriorite(
  orqea: OrqeaClient,
  ctx: UserContext,
  cardId: number,
  priorityId: number,
  revision: number,
) {
  const reponse = await orqea.request(ctx, {
    method: "PUT",
    path: ROUTES_POD.priorite(cardId),
    body: { priority_id: priorityId },
    ifMatchRevision: revision,
    timeoutMs: DELAI_ORQEA_MS,
  });
  return revisionApresEcriture(reponse);
}

export async function deplacerDansBoard(
  orqea: OrqeaClient,
  ctx: UserContext,
  cardId: number,
  listId: number,
  revision: number,
) {
  const reponse = await orqea.request(ctx, {
    method: "POST",
    path: ROUTES_POD.deplacer(cardId),
    body: { list_id: listId },
    ifMatchRevision: revision,
    timeoutMs: DELAI_ORQEA_MS,
  });
  return revisionApresEcriture(reponse);
}
