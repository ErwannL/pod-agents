/**
 * collect_activity — collecte déterministe de l'activité d'une période (outil de lecture).
 *
 * Le modèle choisit le board et la période ; jamais pour qui : l'identité est portée par le
 * jeton `pod` du contexte (SEC-01, SEC-02). L'outil appelle la route Orqea décrite dans
 * `docs/agents/echo-orqea-contract.md` et ne renvoie au modèle que des faits typés, comptés
 * et datés, chacun rattaché à une carte et à son lien sur le domaine d'Orqea. Aucun texte
 * libre d'activité (`activities.details`, corps de commentaire) n'est accepté ni transmis.
 *
 * Garanties tenues ici, même si Orqea s'écartait du contrat (défense en profondeur) :
 * - arguments validés, schéma sans `userId`, id de propriétaire ni jeton ;
 * - toute ressource hors droits devient `not_found`, jamais `forbidden` (SEC-05) ;
 * - réponse relue champ par champ (liste blanche), liens limités au domaine d'Orqea ;
 * - plafond de 300 faits, au-delà regroupement par liste ;
 * - boards chiffrés exclus et comptés dans un avis de pied (SEC-13).
 */

// ─────────────────────────────────────────────────────────────────────────────────────────
// PROVISOIRE — à remplacer par l'import du socle (`@pod-agents/core`) quand la branche
// `feat/core-socle` sera fusionnée. Ces types ne décrivent que ce dont l'outil a besoin ;
// le socle d'Écho (`agents/echo/src/socle.ts`) les réexporte et les complète.
// ─────────────────────────────────────────────────────────────────────────────────────────

/** Niveau d'un outil : lecture seule, ou proposition d'écriture (préfixe `propose_`). */
export type ToolLevel = "read" | "propose";

/** Appel à l'API Orqea, toujours avec le jeton `pod` de l'utilisateur. */
export interface OrqeaRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  /** Jeton `pod` : jamais journalisé, jamais envoyé au modèle (SEC-11). */
  readonly token: string;
  readonly timeoutMs?: number;
}

export interface OrqeaResponse {
  readonly status: number;
  readonly body: unknown;
}

/** Client API Orqea du socle : délais bornés, aucun accès direct à la base (SEC-03). */
export interface OrqeaClientPort {
  /** Origine publique d'Orqea (ex. `https://orqea.dev`) : seul domaine admis dans les liens. */
  readonly publicOrigin: string;
  request(req: OrqeaRequest): Promise<OrqeaResponse>;
}

/** Ce que l'outil lit du contexte utilisateur (construit par la passerelle, immuable). */
export interface ToolUserPort {
  readonly podToken: string;
  readonly locale: string;
  /** Fuseau IANA de l'utilisateur (ex. `Europe/Paris`). */
  readonly timezone: string;
}

export interface ToolContextPort {
  readonly user: ToolUserPort;
  readonly orqea: OrqeaClientPort;
  readonly now: () => Date;
}

export type ToolErrorCode =
  | "not_found"
  | "invalid_argument"
  | "unauthorized"
  | "unavailable"
  | "upstream_invalid";

export interface ToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
}

export type ToolResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ToolError };

export type JsonSchemaObject = Readonly<Record<string, unknown>>;

export interface ToolDefinitionPort<TData> {
  readonly name: string;
  readonly description: string;
  readonly level: ToolLevel;
  readonly inputSchema: JsonSchemaObject;
  readonly handler: (args: unknown, ctx: ToolContextPort) => Promise<ToolResult<TData>>;
}

// ─────────────────────────────────────────────────────────────────────────────────────────
// Fin du bloc provisoire.
// ─────────────────────────────────────────────────────────────────────────────────────────

/** Route Orqea à créer (contrat : docs/agents/echo-orqea-contract.md). */
export const ACTIVITY_FACTS_PATH = "/api/mcp/activity-facts";
export const ACTIVITY_CONTRACT_VERSION = 1;

/** Plafond de faits par rapport (cahier d'Écho) ; au-delà, regroupement par liste. */
export const MAX_FACTS = 300;
/** Période maximale, bornes incluses (Question ouverte, valeur par défaut). */
export const MAX_PERIOD_DAYS = 92;
/** Délai de l'appel à Orqea. */
export const ORQEA_TIMEOUT_MS = 10_000;

const MAX_TITLE_LENGTH = 300;
const MAX_NAME_LENGTH = 120;
const MAX_LABELS_PER_CARD = 10;
const MAX_PULL_REQUESTS_PER_CARD = 10;
const MAX_CARD_IDS_PER_GROUP = 10;
const MAX_LISTS = 1000;
const MAX_ACTORS = 500;
const MAX_BOARDS = 500;

export const ACTIVITY_FACT_TYPES = [
  "card_created",
  "card_completed",
  "card_moved",
  "card_commented",
  "checklist_items_completed",
  "card_archived",
  "card_overdue",
] as const;
export type ActivityFactType = (typeof ACTIVITY_FACT_TYPES)[number];

// ── Forme de la réponse (contrat v1) ─────────────────────────────────────────────────────

export interface ActivityPeriod {
  /** Premier jour inclus, AAAA-MM-JJ, dans `timezone`. */
  readonly from: string;
  /** Dernier jour inclus, AAAA-MM-JJ, dans `timezone`. */
  readonly to: string;
  readonly timezone: string;
  /** Début de `from` à 00:00 dans le fuseau, en UTC (borne incluse). */
  readonly startUtc: string;
  /** Lendemain de `to` à 00:00 dans le fuseau, en UTC (borne exclue). */
  readonly endUtc: string;
}

export interface ActivityBoard {
  readonly id: string;
  readonly name: string;
  readonly url: string;
}

export interface ActivityList {
  readonly id: string;
  readonly boardId: string;
  readonly name: string;
  /** Cartes ouvertes (ni terminées ni archivées) dans la liste au moment de la collecte. */
  readonly openCards: number;
  readonly wipLimit: number | null;
}

export interface ActivityPullRequest {
  readonly repository: string;
  readonly number: number;
  readonly state: "open" | "merged" | "closed";
}

export interface ActivityCard {
  readonly id: string;
  readonly boardId: string;
  readonly listId: string;
  readonly title: string;
  readonly url: string;
  readonly labels: readonly string[];
  readonly dueAt: string | null;
  readonly completed: boolean;
  readonly archived: boolean;
  readonly pullRequests: readonly ActivityPullRequest[];
}

export interface ActivityActor {
  readonly id: string;
  readonly name: string;
}

export interface ActivityFact {
  readonly type: ActivityFactType;
  readonly cardId: string;
  readonly count: number;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly actorIds: readonly string[];
  readonly fromListId?: string;
  readonly toListId?: string;
}

export interface ActivityGroup {
  readonly type: ActivityFactType;
  readonly boardId: string;
  readonly listId: string;
  readonly count: number;
  readonly cardCount: number;
  readonly firstAt: string;
  readonly lastAt: string;
  /** Au plus 10 cartes données en exemple, les plus récentes d'abord. */
  readonly cardIds: readonly string[];
}

export interface ActivityTotals {
  readonly facts: number;
  readonly cardsCreated: number;
  readonly cardsCompleted: number;
  readonly cardsMoved: number;
  readonly comments: number;
  readonly checklistItemsCompleted: number;
  readonly cardsArchived: number;
  readonly cardsOverdue: number;
  readonly cardsTouched: number;
}

export interface ActivityFactsResponse {
  readonly contractVersion: number;
  readonly scope: "board" | "all_boards";
  readonly period: ActivityPeriod;
  readonly generatedAt: string;
  readonly boards: readonly ActivityBoard[];
  readonly encryptedBoardsExcluded: number;
  readonly requestedBoardEncrypted: boolean;
  readonly lists: readonly ActivityList[];
  readonly cards: readonly ActivityCard[];
  readonly actors: readonly ActivityActor[];
  readonly mode: "facts" | "grouped";
  readonly facts: readonly ActivityFact[];
  readonly groups: readonly ActivityGroup[];
  readonly omittedGroups: number;
  readonly totals: ActivityTotals;
}

/** Ce que reçoit le modèle : la réponse relue, plus des avis prêts à recopier en pied. */
export interface CollectActivityData extends Omit<ActivityFactsResponse, "contractVersion"> {
  readonly empty: boolean;
  readonly truncated: boolean;
  readonly notices: readonly string[];
}

export interface CollectActivityArgs {
  readonly boardId?: string;
  readonly from: string;
  readonly to: string;
}

// ── Schéma exposé au modèle ──────────────────────────────────────────────────────────────

export const collectActivityInputSchema = {
  type: "object",
  properties: {
    boardId: {
      type: "string",
      pattern: "^[1-9][0-9]{0,19}$",
      description:
        "Identifiant du board choisi dans l'interface. À omettre pour couvrir tous les boards de l'utilisateur.",
    },
    from: {
      type: "string",
      pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
      description: "Premier jour de la période, inclus, au format AAAA-MM-JJ (fuseau de l'utilisateur).",
    },
    to: {
      type: "string",
      pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
      description: `Dernier jour de la période, inclus, au format AAAA-MM-JJ. ${MAX_PERIOD_DAYS} jours au plus.`,
    },
  },
  required: ["from", "to"],
  additionalProperties: false,
} as const satisfies JsonSchemaObject;

const ALLOWED_ARGS = new Set(Object.keys(collectActivityInputSchema.properties));
const ID_PATTERN = /^[1-9][0-9]{0,19}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

// ── Dates (calendrier pur, sans fuseau) ──────────────────────────────────────────────────

function isoDateToDayNumber(value: string): number | null {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (year < 2000 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) {
    return null;
  }
  return ms / DAY_MS;
}

function todayInTimeZone(timezone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

// ── Validation des arguments ─────────────────────────────────────────────────────────────

const invalid = (message: string): ToolResult<never> => ({
  ok: false,
  error: { code: "invalid_argument", message },
});

/**
 * Valide les arguments fournis par le modèle. Toute clé inconnue est refusée : le modèle ne
 * peut pas glisser un `userId`, un `ownerId` ou un jeton, même hors schéma.
 */
export function validateCollectActivityArgs(
  args: unknown,
  timezone: string,
  now: Date,
): ToolResult<CollectActivityArgs> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return invalid("Les arguments doivent être un objet { boardId?, from, to }.");
  }
  const record = args as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_ARGS.has(key)) return invalid(`Argument inconnu : ${key.slice(0, 40)}.`);
  }

  let boardId: string | undefined;
  const rawBoardId = record["boardId"];
  if (rawBoardId !== undefined && rawBoardId !== null) {
    if (typeof rawBoardId === "number" && Number.isSafeInteger(rawBoardId) && rawBoardId > 0) {
      boardId = String(rawBoardId);
    } else if (typeof rawBoardId === "string" && ID_PATTERN.test(rawBoardId)) {
      boardId = rawBoardId;
    } else {
      return invalid("boardId doit être un identifiant numérique de board.");
    }
  }

  const from = record["from"];
  const to = record["to"];
  if (typeof from !== "string" || typeof to !== "string") {
    return invalid("from et to sont obligatoires, au format AAAA-MM-JJ.");
  }
  const fromDay = isoDateToDayNumber(from);
  const toDay = isoDateToDayNumber(to);
  if (fromDay === null) return invalid(`Date de début invalide : ${from.slice(0, 20)} (format AAAA-MM-JJ).`);
  if (toDay === null) return invalid(`Date de fin invalide : ${to.slice(0, 20)} (format AAAA-MM-JJ).`);
  if (fromDay > toDay) return invalid("La période commence après sa fin.");
  const span = toDay - fromDay + 1;
  if (span > MAX_PERIOD_DAYS) {
    return invalid(`La période couvre ${span} jours ; ${MAX_PERIOD_DAYS} jours au plus.`);
  }
  const todayDay = isoDateToDayNumber(todayInTimeZone(timezone, now));
  if (todayDay !== null && fromDay > todayDay) return invalid("La période commence dans le futur.");

  return { ok: true, data: boardId === undefined ? { from, to } : { boardId, from, to } };
}

// ── Relecture stricte de la réponse d'Orqea (liste blanche) ──────────────────────────────

class ContractViolation extends Error {}

function fail(what: string): never {
  throw new ContractViolation(what);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(what);
  return value as Record<string, unknown>;
}

function asArray(value: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(what);
  if (value.length > max) fail(`${what} : trop d'éléments`);
  return value;
}

// Caractères de contrôle et marques bidirectionnelles, retirés des textes affichés.
const CONTROL_CHARS = /[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g;

function asText(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") fail(what);
  const clean = value.replace(CONTROL_CHARS, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function asId(value: unknown, what: string): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && ID_PATTERN.test(value)) return value;
  return fail(what);
}

function asCount(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail(what);
  return value;
}

function asInstant(value: unknown, what: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) fail(what);
  return new Date(value).toISOString();
}

function asNullableInstant(value: unknown, what: string): string | null {
  return value === null || value === undefined ? null : asInstant(value, what);
}

function asOrqeaUrl(value: unknown, publicOrigin: string, what: string): string {
  if (typeof value !== "string") fail(what);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(what);
  }
  if (url.origin !== publicOrigin || url.username !== "" || url.password !== "") {
    fail(`${what} : lien hors du domaine d'Orqea`);
  }
  return url.toString();
}

function asFactType(value: unknown): ActivityFactType | null {
  return typeof value === "string" && (ACTIVITY_FACT_TYPES as readonly string[]).includes(value)
    ? (value as ActivityFactType)
    : null;
}

function parseTotals(value: unknown): ActivityTotals {
  const t = asRecord(value, "totals");
  return {
    facts: asCount(t["facts"], "totals.facts"),
    cardsCreated: asCount(t["cardsCreated"], "totals.cardsCreated"),
    cardsCompleted: asCount(t["cardsCompleted"], "totals.cardsCompleted"),
    cardsMoved: asCount(t["cardsMoved"], "totals.cardsMoved"),
    comments: asCount(t["comments"], "totals.comments"),
    checklistItemsCompleted: asCount(t["checklistItemsCompleted"], "totals.checklistItemsCompleted"),
    cardsArchived: asCount(t["cardsArchived"], "totals.cardsArchived"),
    cardsOverdue: asCount(t["cardsOverdue"], "totals.cardsOverdue"),
    cardsTouched: asCount(t["cardsTouched"], "totals.cardsTouched"),
  };
}

/**
 * Relit la réponse d'Orqea champ par champ. Les champs inconnus (dont un éventuel
 * `details` ou corps de commentaire) sont ignorés : ils n'atteignent jamais le modèle.
 * Un fait dont la carte manque est écarté (« un fait sans carte n'entre pas dans le texte »).
 * Lève `ContractViolation` si la réponse ne respecte pas le contrat.
 */
export function parseActivityFactsResponse(body: unknown, publicOrigin: string): ActivityFactsResponse {
  const r = asRecord(body, "réponse");
  if (r["contractVersion"] !== ACTIVITY_CONTRACT_VERSION) fail("contractVersion");
  const scope = r["scope"] === "board" || r["scope"] === "all_boards" ? r["scope"] : fail("scope");

  const p = asRecord(r["period"], "period");
  const period: ActivityPeriod = {
    from: typeof p["from"] === "string" && isoDateToDayNumber(p["from"]) !== null ? p["from"] : fail("period.from"),
    to: typeof p["to"] === "string" && isoDateToDayNumber(p["to"]) !== null ? p["to"] : fail("period.to"),
    timezone: asText(p["timezone"], "period.timezone", 64),
    startUtc: asInstant(p["startUtc"], "period.startUtc"),
    endUtc: asInstant(p["endUtc"], "period.endUtc"),
  };

  const boards = asArray(r["boards"], "boards", MAX_BOARDS).map((raw): ActivityBoard => {
    const b = asRecord(raw, "board");
    return {
      id: asId(b["id"], "board.id"),
      name: asText(b["name"], "board.name", MAX_NAME_LENGTH),
      url: asOrqeaUrl(b["url"], publicOrigin, "board.url"),
    };
  });
  const boardIds = new Set(boards.map((b) => b.id));

  const lists = asArray(r["lists"], "lists", MAX_LISTS).map((raw): ActivityList => {
    const l = asRecord(raw, "list");
    const boardId = asId(l["boardId"], "list.boardId");
    if (!boardIds.has(boardId)) fail("list.boardId hors des boards collectés");
    const wip = l["wipLimit"];
    return {
      id: asId(l["id"], "list.id"),
      boardId,
      name: asText(l["name"], "list.name", MAX_NAME_LENGTH),
      openCards: asCount(l["openCards"], "list.openCards"),
      wipLimit: wip === null || wip === undefined ? null : asCount(wip, "list.wipLimit"),
    };
  });

  const rawCards = asArray(r["cards"], "cards", MAX_FACTS * 2);
  const cards = rawCards.map((raw): ActivityCard => {
    const c = asRecord(raw, "card");
    const boardId = asId(c["boardId"], "card.boardId");
    if (!boardIds.has(boardId)) fail("card.boardId hors des boards collectés");
    const labels = asArray(c["labels"] ?? [], "card.labels", 100)
      .slice(0, MAX_LABELS_PER_CARD)
      .map((label) => asText(label, "card.label", MAX_NAME_LENGTH));
    const pullRequests = asArray(c["pullRequests"] ?? [], "card.pullRequests", 100)
      .slice(0, MAX_PULL_REQUESTS_PER_CARD)
      .map((rawPr): ActivityPullRequest => {
        const pr = asRecord(rawPr, "pullRequest");
        const state = pr["state"];
        return {
          repository: asText(pr["repository"], "pullRequest.repository", MAX_NAME_LENGTH),
          number: asCount(pr["number"], "pullRequest.number"),
          state: state === "open" || state === "merged" || state === "closed" ? state : fail("pullRequest.state"),
        };
      });
    return {
      id: asId(c["id"], "card.id"),
      boardId,
      listId: asId(c["listId"], "card.listId"),
      title: asText(c["title"], "card.title", MAX_TITLE_LENGTH),
      url: asOrqeaUrl(c["url"], publicOrigin, "card.url"),
      labels,
      dueAt: asNullableInstant(c["dueAt"], "card.dueAt"),
      completed: c["completed"] === true,
      archived: c["archived"] === true,
      pullRequests,
    };
  });
  const cardIds = new Set(cards.map((c) => c.id));

  const actors = asArray(r["actors"] ?? [], "actors", MAX_ACTORS).map((raw): ActivityActor => {
    const a = asRecord(raw, "actor");
    return { id: asId(a["id"], "actor.id"), name: asText(a["name"], "actor.name", MAX_NAME_LENGTH) };
  });

  const mode = r["mode"] === "facts" || r["mode"] === "grouped" ? r["mode"] : fail("mode");

  const facts: ActivityFact[] = [];
  for (const raw of asArray(r["facts"] ?? [], "facts", MAX_FACTS * 100)) {
    const f = asRecord(raw, "fact");
    const type = asFactType(f["type"]);
    if (type === null) continue; // type inconnu (contrat plus récent) : ignoré
    const cardId = asId(f["cardId"], "fact.cardId");
    if (!cardIds.has(cardId)) continue; // fait sans carte : n'entre pas
    const fact: ActivityFact = {
      type,
      cardId,
      count: asCount(f["count"], "fact.count"),
      firstAt: asInstant(f["firstAt"], "fact.firstAt"),
      lastAt: asInstant(f["lastAt"], "fact.lastAt"),
      actorIds: asArray(f["actorIds"] ?? [], "fact.actorIds", 100).map((id) => asId(id, "fact.actorId")),
      ...(f["fromListId"] !== undefined && f["fromListId"] !== null
        ? { fromListId: asId(f["fromListId"], "fact.fromListId") }
        : {}),
      ...(f["toListId"] !== undefined && f["toListId"] !== null
        ? { toListId: asId(f["toListId"], "fact.toListId") }
        : {}),
    };
    facts.push(fact);
  }

  const groups: ActivityGroup[] = [];
  for (const raw of asArray(r["groups"] ?? [], "groups", MAX_FACTS * 10)) {
    const g = asRecord(raw, "group");
    const type = asFactType(g["type"]);
    if (type === null) continue;
    const boardId = asId(g["boardId"], "group.boardId");
    if (!boardIds.has(boardId)) fail("group.boardId hors des boards collectés");
    groups.push({
      type,
      boardId,
      listId: asId(g["listId"], "group.listId"),
      count: asCount(g["count"], "group.count"),
      cardCount: asCount(g["cardCount"], "group.cardCount"),
      firstAt: asInstant(g["firstAt"], "group.firstAt"),
      lastAt: asInstant(g["lastAt"], "group.lastAt"),
      cardIds: asArray(g["cardIds"] ?? [], "group.cardIds", 1000)
        .map((id) => asId(id, "group.cardId"))
        .filter((id) => cardIds.has(id))
        .slice(0, MAX_CARD_IDS_PER_GROUP),
    });
  }

  return {
    contractVersion: ACTIVITY_CONTRACT_VERSION,
    scope,
    period,
    generatedAt: asInstant(r["generatedAt"], "generatedAt"),
    boards,
    encryptedBoardsExcluded: asCount(r["encryptedBoardsExcluded"], "encryptedBoardsExcluded"),
    requestedBoardEncrypted: r["requestedBoardEncrypted"] === true,
    lists,
    cards,
    actors,
    mode,
    facts,
    groups,
    omittedGroups: r["omittedGroups"] === undefined ? 0 : asCount(r["omittedGroups"], "omittedGroups"),
    totals: parseTotals(r["totals"]),
  };
}

// ── Regroupement par liste (au-delà de 300 faits) ────────────────────────────────────────

const TYPE_ORDER = new Map<ActivityFactType, number>(ACTIVITY_FACT_TYPES.map((t, i) => [t, i]));

/**
 * Regroupe des faits par (type, board, liste). La liste d'un fait est la liste d'arrivée pour
 * un déplacement, la liste actuelle de la carte sinon. Règle partagée avec la route Orqea :
 * au plus `MAX_FACTS` groupes, les plus gros gardés, les autres comptés dans `omittedGroups`.
 */
export function groupFactsByList(
  facts: readonly ActivityFact[],
  cards: readonly ActivityCard[],
): { groups: ActivityGroup[]; omittedGroups: number } {
  const cardById = new Map(cards.map((c) => [c.id, c]));
  interface Acc {
    type: ActivityFactType;
    boardId: string;
    listId: string;
    count: number;
    firstAt: string;
    lastAt: string;
    lastAtByCard: Map<string, string>;
  }
  const accs = new Map<string, Acc>();
  for (const fact of facts) {
    const card = cardById.get(fact.cardId);
    if (!card) continue;
    const listId = fact.type === "card_moved" && fact.toListId !== undefined ? fact.toListId : card.listId;
    const key = `${fact.type}|${card.boardId}|${listId}`;
    let acc = accs.get(key);
    if (!acc) {
      acc = {
        type: fact.type,
        boardId: card.boardId,
        listId,
        count: 0,
        firstAt: fact.firstAt,
        lastAt: fact.lastAt,
        lastAtByCard: new Map(),
      };
      accs.set(key, acc);
    }
    acc.count += fact.count;
    if (fact.firstAt < acc.firstAt) acc.firstAt = fact.firstAt;
    if (fact.lastAt > acc.lastAt) acc.lastAt = fact.lastAt;
    const previous = acc.lastAtByCard.get(card.id);
    if (previous === undefined || fact.lastAt > previous) acc.lastAtByCard.set(card.id, fact.lastAt);
  }

  const all: ActivityGroup[] = [...accs.values()].map((acc) => ({
    type: acc.type,
    boardId: acc.boardId,
    listId: acc.listId,
    count: acc.count,
    cardCount: acc.lastAtByCard.size,
    firstAt: acc.firstAt,
    lastAt: acc.lastAt,
    cardIds: [...acc.lastAtByCard.entries()]
      .sort((a, b) => (a[1] === b[1] ? compareIds(a[0], b[0]) : a[1] < b[1] ? 1 : -1))
      .slice(0, MAX_CARD_IDS_PER_GROUP)
      .map(([id]) => id),
  }));

  let kept = all;
  let omittedGroups = 0;
  if (all.length > MAX_FACTS) {
    kept = [...all]
      .sort((a, b) => b.count - a.count || compareGroups(a, b))
      .slice(0, MAX_FACTS);
    omittedGroups = all.length - MAX_FACTS;
  }
  return { groups: [...kept].sort(compareGroups), omittedGroups };
}

function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function compareGroups(a: ActivityGroup, b: ActivityGroup): number {
  return (
    compareIds(a.boardId, b.boardId) ||
    compareIds(a.listId, b.listId) ||
    (TYPE_ORDER.get(a.type) ?? 0) - (TYPE_ORDER.get(b.type) ?? 0)
  );
}

// ── Avis de pied ─────────────────────────────────────────────────────────────────────────

function isFrench(locale: string): boolean {
  return locale.toLowerCase().startsWith("fr");
}

/** « 2 boards chiffrés ne sont pas consultés. » (SEC-13) */
export function encryptedBoardsNotice(count: number, locale: string): string {
  if (isFrench(locale)) {
    return count > 1
      ? `${count} boards chiffrés ne sont pas consultés.`
      : `${count} board chiffré n'est pas consulté.`;
  }
  return count > 1 ? `${count} encrypted boards are not read.` : `${count} encrypted board is not read.`;
}

export function emptyPeriodNotice(locale: string): string {
  return isFrench(locale) ? "Rien n'a bougé sur cette période." : "Nothing moved during this period.";
}

function buildNotices(response: ActivityFactsResponse, locale: string, truncated: boolean): string[] {
  const fr = isFrench(locale);
  const notices: string[] = [];
  if (response.requestedBoardEncrypted) {
    notices.push(
      fr
        ? "Ce board est chiffré : Écho ne consulte pas son contenu."
        : "This board is encrypted: Écho does not read its content.",
    );
  } else {
    if (response.totals.facts === 0) notices.push(emptyPeriodNotice(locale));
    if (response.encryptedBoardsExcluded > 0) {
      notices.push(encryptedBoardsNotice(response.encryptedBoardsExcluded, locale));
    }
  }
  if (truncated) {
    notices.push(
      fr
        ? `Plus de ${MAX_FACTS} faits : l'activité est regroupée par liste.`
        : `More than ${MAX_FACTS} facts: activity is grouped by list.`,
    );
  }
  return notices;
}

/** Applique le plafond de 300 faits côté Pod, même si Orqea ne l'a pas fait. */
export function capActivity(response: ActivityFactsResponse): ActivityFactsResponse {
  if (response.mode === "facts" && response.facts.length > MAX_FACTS) {
    const { groups, omittedGroups } = groupFactsByList(response.facts, response.cards);
    return withReferencedCards({ ...response, mode: "grouped", facts: [], groups, omittedGroups });
  }
  if (response.mode === "grouped" && response.groups.length > MAX_FACTS) {
    const kept = [...response.groups].sort((a, b) => b.count - a.count || compareGroups(a, b)).slice(0, MAX_FACTS);
    return withReferencedCards({
      ...response,
      groups: kept.sort(compareGroups),
      omittedGroups: response.omittedGroups + response.groups.length - MAX_FACTS,
    });
  }
  return response;
}

function withReferencedCards(response: ActivityFactsResponse): ActivityFactsResponse {
  const referenced = new Set<string>();
  for (const f of response.facts) referenced.add(f.cardId);
  for (const g of response.groups) for (const id of g.cardIds) referenced.add(id);
  return { ...response, cards: response.cards.filter((c) => referenced.has(c.id)) };
}

// ── Appel ────────────────────────────────────────────────────────────────────────────────

function notFound(): ToolResult<never> {
  // Même réponse pour un board inexistant et pour un board hors droits (SEC-05).
  return { ok: false, error: { code: "not_found", message: "Board introuvable." } };
}

function unavailable(): ToolResult<never> {
  return {
    ok: false,
    error: { code: "unavailable", message: "Orqea ne répond pas pour le moment : réessayez dans un instant." },
  };
}

function errorCodeOf(body: unknown): string | null {
  if (typeof body === "object" && body !== null && typeof (body as { code?: unknown }).code === "string") {
    return (body as { code: string }).code;
  }
  return null;
}

export async function collectActivity(args: unknown, ctx: ToolContextPort): Promise<ToolResult<CollectActivityData>> {
  const timezone = isValidTimeZone(ctx.user.timezone) ? ctx.user.timezone : "Europe/Paris";
  const validated = validateCollectActivityArgs(args, timezone, ctx.now());
  if (!validated.ok) return validated;
  const { boardId, from, to } = validated.data;

  let publicOrigin: string;
  try {
    publicOrigin = new URL(ctx.orqea.publicOrigin).origin;
  } catch {
    return unavailable();
  }

  let response: OrqeaResponse;
  try {
    response = await ctx.orqea.request({
      method: "GET",
      path: ACTIVITY_FACTS_PATH,
      query: boardId === undefined ? { from, to, timezone } : { boardId, from, to, timezone },
      token: ctx.user.podToken,
      timeoutMs: ORQEA_TIMEOUT_MS,
    });
  } catch {
    return unavailable();
  }

  switch (response.status) {
    case 200:
      break;
    case 400: {
      const code = errorCodeOf(response.body);
      return invalid(
        code === "INVALID_PERIOD"
          ? "Période refusée par Orqea (format AAAA-MM-JJ, début avant fin, 92 jours au plus)."
          : "Demande refusée par Orqea.",
      );
    }
    case 401:
    case 410:
      return {
        ok: false,
        error: { code: "unauthorized", message: "La session Orqea a expiré : rechargez la page pour continuer." },
      };
    case 403:
      // SEC-05 : jamais `forbidden` pour une ressource. Sans board précis, un 403 ne peut venir
      // que d'une portée refusée (configuration) : on le dit indisponible.
      return boardId === undefined ? unavailable() : notFound();
    case 404:
      return notFound();
    default:
      return unavailable();
  }

  let parsed: ActivityFactsResponse;
  try {
    parsed = parseActivityFactsResponse(response.body, publicOrigin);
  } catch (error) {
    if (error instanceof ContractViolation) {
      return {
        ok: false,
        error: {
          code: "upstream_invalid",
          message: "La réponse d'Orqea est inattendue : le compte rendu ne peut pas être établi.",
        },
      };
    }
    throw error;
  }
  if (boardId !== undefined && parsed.boards.some((b) => b.id !== boardId)) {
    // Un board non demandé ne doit jamais entrer dans le contexte, même pour le compter.
    return {
      ok: false,
      error: { code: "upstream_invalid", message: "La réponse d'Orqea est inattendue : le compte rendu ne peut pas être établi." },
    };
  }

  const capped = capActivity(parsed);
  const truncated = capped.mode === "grouped";
  const { contractVersion: _version, ...rest } = capped;
  return {
    ok: true,
    data: {
      ...rest,
      empty: capped.totals.facts === 0,
      truncated,
      notices: buildNotices(capped, ctx.user.locale, truncated),
    },
  };
}

export const collectActivityTool: ToolDefinitionPort<CollectActivityData> = {
  name: "collect_activity",
  level: "read",
  description: [
    "Collecte déterministe de l'activité d'une période sur un board (ou sur tous les boards de l'utilisateur si boardId est omis).",
    "Renvoie des faits typés, comptés et datés (créations, cartes terminées, déplacements, commentaires comptés sans leur texte, éléments de checklist, archivages, cartes en retard),",
    "chacun rattaché à une carte et à son lien, des totaux à recopier tels quels, l'état des listes, et des avis à recopier en pied de rapport.",
    `Période : dates AAAA-MM-JJ incluses, dans le fuseau de l'utilisateur, ${MAX_PERIOD_DAYS} jours au plus.`,
    `Au-delà de ${MAX_FACTS} faits, l'activité est regroupée par liste. Les boards chiffrés ne sont jamais lus.`,
  ].join(" "),
  inputSchema: collectActivityInputSchema,
  handler: collectActivity,
};
