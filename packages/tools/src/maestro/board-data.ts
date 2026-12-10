/**
 * Lecture d'un board pour Maestro : accès (introuvable, chiffré), structure, cartes.
 *
 * Tout passe par `ctx.orqea.get` (lecture seule, jeton de l'utilisateur). Les réponses d'Orqea
 * sont lues avec indulgence (tableau nu ou objet enveloppe, ids numériques ou chaînes) puis
 * réduites à des types stricts : seuls les champs listés ici entrent dans le Pod
 * (jamais l'adresse e-mail d'un membre, jamais la description longue d'une carte).
 */
import { LIMITS } from "./limits.js";
import {
  OrqeaHttpError,
  OrqeaUnavailableError,
  type MaestroToolContext,
  type ToolFailure,
} from "./ports.js";
import { ROUTES } from "./routes.js";

export interface BoardRef {
  readonly id: number;
  readonly title: string;
}

export type BoardAccessLevel = "owner" | "member" | "unknown";

/** Nature d'une liste, déduite de son titre (voir README, « Question ouverte : listes Fait et Archives »). */
export type ListKind = "open" | "done" | "archive";

export interface ListInfo {
  readonly id: number;
  readonly title: string;
  readonly position: number;
  readonly kind: ListKind;
}

export interface LabelInfo {
  readonly id: number;
  readonly title: string;
}

export interface PriorityInfo {
  readonly id: number;
  readonly title: string;
}

export interface MemberInfo {
  readonly id: number;
  readonly name: string;
}

export interface ChecklistSummary {
  readonly total: number;
  readonly done: number;
}

/** État d'une carte tel que Maestro le connaît (aucune description longue). */
export interface CardState {
  readonly id: number;
  readonly title: string;
  readonly listId: number;
  readonly position: number;
  readonly assigneeIds: readonly number[];
  readonly labelIds: readonly number[];
  readonly priorityId: number | null;
  readonly complexity: string | null;
  readonly startAt: string | null;
  readonly dueAt: string | null;
  readonly reminderMinutes: number | null;
  readonly checklist: ChecklistSummary | null;
  /** « Terminée » selon Orqea (route `tasks`) ; `null` si Orqea ne le dit pas (repli). */
  readonly done: boolean | null;
}

export interface BoardSnapshot {
  readonly board: BoardRef;
  readonly access: BoardAccessLevel;
  readonly lists: readonly ListInfo[];
  readonly labels: readonly LabelInfo[];
  readonly priorities: readonly PriorityInfo[];
  readonly members: readonly MemberInfo[];
  readonly cards: readonly CardState[];
  /** Plus de `LIMITS.snapshotMaxCards` cartes : seules les premières ont été lues. */
  readonly truncated: boolean;
  /** `orqea` : route `GET /api/boards/:id/tasks` ; `repli` : listes puis cartes de chaque liste. */
  readonly source: "orqea" | "repli";
}

// ---------------------------------------------------------------------------
// Échecs
// ---------------------------------------------------------------------------

export const NOT_FOUND_MESSAGE = "Introuvable : ce board n'existe pas ou vous n'y avez pas accès.";

export function failure(
  error: ToolFailure["error"],
  message: string,
  ctx?: MaestroToolContext,
): ToolFailure {
  return ctx ? { ok: false, error, message, now: ctx.now().toISOString() } : { ok: false, error, message };
}

/**
 * Traduit une erreur d'Orqea en échec d'outil. 403 et 404 donnent tous deux `not_found`
 * (SEC-05 : jamais `forbidden`, et aucun moyen de distinguer « n'existe pas » de « pas à vous »).
 */
export function failureFromError(err: unknown, ctx: MaestroToolContext): ToolFailure {
  if (err instanceof OrqeaHttpError) {
    if (err.status === 401) {
      return failure("unauthorized", "Session expirée ou révoquée : l'utilisateur doit se reconnecter.", ctx);
    }
    if (err.status === 403 || err.status === 404) return failure("not_found", NOT_FOUND_MESSAGE, ctx);
    if (err.status >= 500) return failure("orqea_unavailable", "Orqea ne répond pas pour l'instant ; réessayez.", ctx);
    return failure("orqea_unavailable", `Orqea a refusé la lecture (${err.status}).`, ctx);
  }
  if (err instanceof OrqeaUnavailableError) {
    return failure("orqea_unavailable", "Orqea ne répond pas pour l'instant ; réessayez.", ctx);
  }
  throw err;
}

export function isFailure(v: unknown): v is ToolFailure {
  return typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false;
}

/** Une route absente ou fermée à la portée `pod` (repli possible), par opposition à « hors droits ». */
function routeUnavailable(err: unknown): boolean {
  return (
    err instanceof OrqeaHttpError &&
    (err.status === 404 || err.status === 405 || err.status === 501 || (err.status === 403 && err.code === "TOKEN_SCOPE"))
  );
}

// ---------------------------------------------------------------------------
// Lecture indulgente des réponses d'Orqea
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;

const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** Tableau nu, ou `body[key]`, ou tableau vide. */
export function arrayOf(body: unknown, key: string): Raw[] {
  const arr = Array.isArray(body) ? body : isRaw(body) && Array.isArray(body[key]) ? (body[key] as unknown[]) : [];
  return arr.filter(isRaw);
}

/** Entier strictement positif (Orqea accepte des ids numériques ou en chaîne). */
export function idOf(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const numOr = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const truthy = (v: unknown): boolean => v === true || v === 1 || v === "1" || v === "true";

function idsOf(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const out: number[] = [];
  for (const x of v) {
    const n = isRaw(x) ? idOf(x.id ?? x.user_id ?? x.label_id) : idOf(x);
    if (n !== null && !out.includes(n)) out.push(n);
  }
  return out;
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

const ARCHIVE_RE = /^archiv/;
const DONE_RE =
  /^(done|fait|faits|faite|faites|termine|terminee|terminees|termines|livre|livree|livrees|livres|clos|close|closed|complete|completed|finished|hecho|terminado|erledigt|fertig|concluido|chiuso)\b/;

/** Archives : titre commençant par « archiv » ; Fait : titres usuels de liste terminale. */
export function classifyList(title: string): ListKind {
  const t = fold(title);
  if (ARCHIVE_RE.test(t)) return "archive";
  if (DONE_RE.test(t)) return "done";
  return "open";
}

const EMAIL_RE = /[^\s@]+@[^\s@]+/;

/**
 * Nom affichable d'un membre, **sans jamais** l'adresse e-mail : si le seul nom connu ressemble
 * à une adresse (nom d'utilisateur = e-mail), on rend « Membre n°id ».
 */
export function memberName(raw: Raw, id: number): string {
  const first = str(raw.first_name);
  const last = str(raw.last_name);
  const candidates = [
    str(raw.display_name),
    str(raw.name),
    first || last ? [first, last].filter(Boolean).join(" ") : null,
    str(raw.username),
  ];
  for (const c of candidates) {
    const t = c?.trim();
    if (t && !EMAIL_RE.test(t)) return t.slice(0, 80);
  }
  return `Membre n°${id}`;
}

export function parseMembers(body: unknown): MemberInfo[] {
  const out: MemberInfo[] = [];
  for (const raw of arrayOf(body, "members")) {
    const id = idOf(raw.id ?? raw.user_id);
    if (id !== null && !out.some((m) => m.id === id)) out.push({ id, name: memberName(raw, id) });
  }
  return out;
}

export function parseLists(body: unknown, boardId: number): ListInfo[] {
  const out: ListInfo[] = [];
  arrayOf(body, "lists").forEach((raw, index) => {
    const id = idOf(raw.id);
    const b = raw.board_id === undefined ? boardId : idOf(raw.board_id);
    if (id === null || b !== boardId) return;
    const title = str(raw.title) ?? str(raw.name) ?? `Liste ${id}`;
    out.push({ id, title, position: numOr(raw.position, index), kind: classifyList(title) });
  });
  return out.sort((a, b) => a.position - b.position);
}

function parseNamed(body: unknown, key: string): { id: number; title: string }[] {
  const out: { id: number; title: string }[] = [];
  for (const raw of arrayOf(body, key)) {
    const id = idOf(raw.id);
    if (id !== null) out.push({ id, title: str(raw.title) ?? str(raw.name) ?? `#${id}` });
  }
  return out;
}

function parseChecklist(v: unknown): ChecklistSummary | null {
  if (!isRaw(v)) return null;
  const total = numOr(v.total, NaN);
  const done = numOr(v.done, NaN);
  return Number.isFinite(total) && Number.isFinite(done) ? { total, done } : null;
}

/** Carte au format de `GET /api/cards` ou de la route `tasks` (contrat §2). */
export function parseCard(raw: Raw, fallbackListId?: number): CardState | null {
  const id = idOf(raw.id);
  const listId = idOf(raw.list_id) ?? fallbackListId ?? null;
  if (id === null || listId === null) return null;
  const priorityId = idOf(raw.priority_id) ?? (isRaw(raw.priority) ? idOf(raw.priority.id) : null);
  return {
    id,
    title: str(raw.title) ?? "",
    listId,
    position: numOr(raw.position, 0),
    assigneeIds: raw.assignee_ids !== undefined ? idsOf(raw.assignee_ids) : idsOf(raw.members),
    labelIds: raw.label_ids !== undefined ? idsOf(raw.label_ids) : idsOf(raw.labels),
    priorityId,
    complexity: str(raw.complexity),
    startAt: str(raw.start_datetime),
    dueAt: str(raw.end_datetime),
    reminderMinutes: typeof raw.reminder_minutes === "number" ? raw.reminder_minutes : null,
    checklist: parseChecklist(raw.checklist),
    done: typeof raw.done === "boolean" ? raw.done : null,
  };
}

// ---------------------------------------------------------------------------
// Accès au board
// ---------------------------------------------------------------------------

export interface OpenBoard {
  readonly ok: true;
  readonly board: BoardRef;
  readonly access: BoardAccessLevel;
}

/**
 * Ouvre un board : `not_found` s'il est hors droits, `encrypted_board` s'il est chiffré (SEC-13 :
 * on s'arrête là, aucune autre route du board n'est appelée).
 */
export async function openBoard(ctx: MaestroToolContext, boardId: number): Promise<OpenBoard | ToolFailure> {
  let body: unknown;
  try {
    body = await ctx.orqea.get(ROUTES.board(boardId));
  } catch (err) {
    return failureFromError(err, ctx);
  }
  const raw = isRaw(body) && isRaw(body.board) ? body.board : isRaw(body) ? body : null;
  const id = raw ? idOf(raw.id) : null;
  if (!raw || id !== boardId) return failure("not_found", NOT_FOUND_MESSAGE, ctx);
  if (truthy(raw.encrypted) || truthy(raw.is_encrypted)) {
    return failure(
      "encrypted_board",
      "Ce board est chiffré : Maestro ne le consulte pas (son contenu n'entre jamais dans le Pod). Ne demandez pas la phrase de passe.",
      ctx,
    );
  }
  const accessRaw = isRaw(body) ? body.access : undefined;
  const access: BoardAccessLevel = accessRaw === "owner" || accessRaw === "member" ? accessRaw : "unknown";
  return { ok: true, board: { id, title: str(raw.title) ?? `Board ${id}` }, access };
}

// ---------------------------------------------------------------------------
// Cartes d'un board : route `tasks` si elle existe, sinon repli listes + cartes
// ---------------------------------------------------------------------------

interface CardsLoad {
  cards: CardState[];
  truncated: boolean;
  source: "orqea" | "repli";
}

async function loadCardsFromTasksRoute(ctx: MaestroToolContext, boardId: number, lists: readonly ListInfo[]): Promise<CardsLoad> {
  const listIds = new Set(lists.map((l) => l.id));
  const cards: CardState[] = [];
  let cursor: string | undefined;
  for (;;) {
    const body = await ctx.orqea.get(ROUTES.boardTasks(boardId), { limit: 200, cursor });
    for (const raw of arrayOf(body, "tasks")) {
      const c = parseCard(raw);
      // Une carte d'une liste qui n'est pas celle du board est ignorée (défense en profondeur).
      if (c && listIds.has(c.listId)) cards.push(c);
    }
    const next = isRaw(body) ? str(body.next_cursor) : null;
    if (!next || cards.length >= LIMITS.snapshotMaxCards) {
      return { cards: cards.slice(0, LIMITS.snapshotMaxCards), truncated: Boolean(next) || cards.length > LIMITS.snapshotMaxCards, source: "orqea" };
    }
    cursor = next;
  }
}

async function loadCardsFallback(ctx: MaestroToolContext, lists: readonly ListInfo[]): Promise<CardsLoad> {
  const perList = await Promise.all(
    lists.map(async (l) => {
      const body = await ctx.orqea.get(ROUTES.cards(), { list_id: l.id });
      return arrayOf(body, "cards")
        .map((raw) => parseCard(raw, l.id))
        .filter((c): c is CardState => c !== null && c.listId === l.id);
    }),
  );
  const all = perList.flat();
  return { cards: all.slice(0, LIMITS.snapshotMaxCards), truncated: all.length > LIMITS.snapshotMaxCards, source: "repli" };
}

async function loadCards(ctx: MaestroToolContext, boardId: number, lists: readonly ListInfo[]): Promise<CardsLoad> {
  try {
    return await loadCardsFromTasksRoute(ctx, boardId, lists);
  } catch (err) {
    if (!routeUnavailable(err)) throw err;
    return loadCardsFallback(ctx, lists);
  }
}

/** Ordre d'affichage : position de la liste, puis position dans la liste. */
export function sortCards(cards: readonly CardState[], lists: readonly ListInfo[]): CardState[] {
  const rank = new Map(lists.map((l, i) => [l.id, i]));
  return [...cards].sort(
    (a, b) => (rank.get(a.listId) ?? 1e9) - (rank.get(b.listId) ?? 1e9) || a.position - b.position || a.id - b.id,
  );
}

export interface SnapshotParts {
  readonly lists?: boolean;
  readonly labels?: boolean;
  readonly priorities?: boolean;
  readonly members?: boolean;
  readonly cards?: boolean;
}

const ALL_PARTS: Required<SnapshotParts> = { lists: true, labels: true, priorities: true, members: true, cards: true };

/**
 * Photographie d'un board (après `openBoard`). Les parties non demandées restent vides.
 * Les cartes ont besoin des listes : elles sont lues dès que `cards` est demandé.
 */
export async function loadSnapshot(
  ctx: MaestroToolContext,
  opened: OpenBoard,
  parts: SnapshotParts = ALL_PARTS,
): Promise<BoardSnapshot | ToolFailure> {
  const boardId = opened.board.id;
  try {
    const needLists = Boolean(parts.lists || parts.cards);
    const [listsBody, labelsBody, prioritiesBody, membersBody] = await Promise.all([
      needLists ? ctx.orqea.get(ROUTES.lists(), { board_id: boardId }) : Promise.resolve([]),
      parts.labels ? ctx.orqea.get(ROUTES.labels(boardId)) : Promise.resolve([]),
      parts.priorities ? getOptional(ctx, ROUTES.priorities(boardId)) : Promise.resolve([]),
      parts.members ? ctx.orqea.get(ROUTES.members(boardId)) : Promise.resolve([]),
    ]);
    const lists = parseLists(listsBody, boardId);
    const load: CardsLoad = parts.cards ? await loadCards(ctx, boardId, lists) : { cards: [], truncated: false, source: "orqea" };
    return {
      board: opened.board,
      access: opened.access,
      lists,
      labels: parseNamed(labelsBody, "labels"),
      priorities: parseNamed(prioritiesBody, "priorities"),
      members: parseMembers(membersBody),
      cards: sortCards(load.cards, lists),
      truncated: load.truncated,
      source: load.source,
    };
  } catch (err) {
    return failureFromError(err, ctx);
  }
}

/** Une route dont l'absence n'empêche pas de travailler (priorités) : absente = liste vide. */
async function getOptional(ctx: MaestroToolContext, path: string): Promise<unknown> {
  try {
    return await ctx.orqea.get(path);
  } catch (err) {
    if (routeUnavailable(err)) return [];
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Faits dérivés
// ---------------------------------------------------------------------------

/**
 * Une carte est fermée si elle est dans la liste d'archives ; sinon Orqea fait foi quand il le
 * dit (`done`), et à défaut une liste « Fait » ferme la carte.
 */
export function isClosed(card: Pick<CardState, "done" | "listId">, lists: readonly ListInfo[]): boolean {
  const kind = lists.find((l) => l.id === card.listId)?.kind;
  if (kind === "archive") return true;
  if (card.done !== null) return card.done;
  return kind === "done";
}

export function isOverdue(card: Pick<CardState, "dueAt">, now: Date): boolean {
  if (!card.dueAt) return false;
  const t = Date.parse(card.dueAt);
  return Number.isFinite(t) && t < now.getTime();
}

export function isDueSoon(card: Pick<CardState, "dueAt">, now: Date, days: number = LIMITS.dueSoonDays): boolean {
  if (!card.dueAt) return false;
  const t = Date.parse(card.dueAt);
  return Number.isFinite(t) && t >= now.getTime() && t <= now.getTime() + days * 86_400_000;
}

export function archiveListOf(lists: readonly ListInfo[]): ListInfo | undefined {
  return lists.find((l) => l.kind === "archive");
}
