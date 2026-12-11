/**
 * Ce que l'exécution a réellement collecté : cartes citables (et leurs liens), nombres
 * admis, noms à écarter avant de chercher des nombres dans le texte.
 */

import type { CollectActivityData } from "@pod/tools";
import type { ToolCallRecord } from "../records.ts";

export interface SourceCard {
  readonly id: string;
  readonly title: string;
  readonly url: string;
}

export interface CollectedSources {
  readonly cards: readonly SourceCard[];
  /** Cartes par lien normalisé. */
  readonly cardByUrl: ReadonlyMap<string, SourceCard>;
  /** Tous les nombres présents dans les résultats d'outils (hors identifiants). */
  readonly allowedNumbers: ReadonlySet<number>;
  /** Nombres agrégés (totaux, listes, groupes) : citables dans une puce sans lien. */
  readonly aggregateNumbers: ReadonlySet<number>;
  /** Titres, noms de listes, de boards, d'étiquettes, de dépôts, de personnes. */
  readonly names: readonly string[];
  readonly actorNames: readonly string[];
  /** Noms de boards, de listes et d'étiquettes (un titre de carte identique n'exige pas de lien). */
  readonly structureNames: readonly string[];
  readonly notices: readonly string[];
  readonly encryptedBoardsExcluded: number;
  readonly requestedBoardEncrypted: boolean;
  readonly activityCollections: number;
  readonly taskReads: number;
  /** Au moins une collecte, toutes vides, et aucune carte lue par ailleurs. */
  readonly allEmpty: boolean;
}

/** Normalise un lien d'Orqea : origine, chemin sans barre finale, paramètres triés, sans ancre. */
export function normalizeOrqeaUrl(raw: string, publicOrigin: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.origin !== new URL(publicOrigin).origin || url.username !== "" || url.password !== "") return null;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  const params = [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : "";
  return `${url.origin}${path}${query}`;
}

const ID_KEY = /^(id|.*Id|.*Ids|contractVersion)$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER_IN_TEXT = /(?<![\p{L}\d])\d+(?:[.,]\d+)?(?![\p{L}\d])/gu;

export function numbersInPlainText(text: string): number[] {
  return [...text.matchAll(NUMBER_IN_TEXT)].map((m) => Number(m[0].replace(",", ".")));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parcourt un résultat d'outil et en retient les nombres JSON, hors identifiants. */
function walkNumbers(value: unknown, into: Set<number>, options: { fromStrings: boolean }, key = ""): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (!ID_KEY.test(key)) into.add(value);
    return;
  }
  if (typeof value === "string") {
    if (options.fromStrings && key !== "url" && !ISO_INSTANT.test(value)) {
      for (const n of numbersInPlainText(value)) into.add(n);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (ID_KEY.test(key)) return;
    for (const item of value) walkNumbers(item, into, options, key);
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) walkNumbers(v, into, options, k);
  }
}

/** Résultat de `get_task` (outil du socle, `normalizeTaskDetail`) : les champs utiles au vérificateur. */
interface TaskLike {
  readonly id?: unknown;
  readonly title?: unknown;
  readonly url?: unknown;
  readonly boardTitle?: unknown;
  readonly list?: unknown;
  readonly priority?: unknown;
  readonly labels?: unknown;
  readonly assignees?: unknown;
  readonly comments?: unknown;
  readonly checklist?: unknown;
  /** `{ total, done }` : avancement de la checklist, même quand Orqea n'en rend que le résumé. */
  readonly checklistProgress?: unknown;
  readonly commentCount?: unknown;
}

function taskOf(data: unknown): TaskLike | null {
  if (!isRecord(data)) return null;
  const candidate = isRecord(data["task"]) ? data["task"] : data;
  return typeof candidate["title"] === "string" && typeof candidate["url"] === "string" ? candidate : null;
}

function isActivityData(data: unknown): data is CollectActivityData {
  return isRecord(data) && isRecord(data["totals"]) && Array.isArray(data["cards"]) && Array.isArray(data["notices"]);
}

export function collectSources(toolCalls: readonly ToolCallRecord[], publicOrigin: string): CollectedSources {
  const cardByUrl = new Map<string, SourceCard>();
  const allowed = new Set<number>();
  const aggregates = new Set<number>();
  const names = new Set<string>();
  const actorNames = new Set<string>();
  const structureNames = new Set<string>();
  const notices: string[] = [];
  let encryptedBoardsExcluded = 0;
  let requestedBoardEncrypted = false;
  let activityCollections = 0;
  let emptyCollections = 0;
  let taskReads = 0;

  const addCard = (id: string, title: string, url: string): void => {
    const normalized = normalizeOrqeaUrl(url, publicOrigin);
    if (normalized === null) return;
    cardByUrl.set(normalized, { id, title, url });
    names.add(title);
  };

  for (const call of toolCalls) {
    if (!call.result.ok) continue;
    const data = call.result.data;

    if (call.tool === "collect_activity" && isActivityData(data)) {
      activityCollections += 1;
      if (data.empty) emptyCollections += 1;
      encryptedBoardsExcluded = Math.max(encryptedBoardsExcluded, data.encryptedBoardsExcluded);
      requestedBoardEncrypted ||= data.requestedBoardEncrypted;
      for (const card of data.cards) {
        addCard(card.id, card.title, card.url);
        for (const label of card.labels) {
          names.add(label);
          structureNames.add(label);
        }
        for (const pr of card.pullRequests) names.add(pr.repository);
      }
      for (const board of data.boards) {
        names.add(board.name);
        structureNames.add(board.name);
      }
      for (const list of data.lists) {
        names.add(list.name);
        structureNames.add(list.name);
        aggregates.add(list.openCards);
        if (list.wipLimit !== null) aggregates.add(list.wipLimit);
      }
      for (const actor of data.actors) {
        names.add(actor.name);
        actorNames.add(actor.name);
      }
      for (const value of Object.values(data.totals)) aggregates.add(value);
      for (const group of data.groups) {
        aggregates.add(group.count);
        aggregates.add(group.cardCount);
      }
      aggregates.add(data.encryptedBoardsExcluded);
      if (data.omittedGroups > 0) aggregates.add(data.omittedGroups);
      for (const notice of data.notices) {
        notices.push(notice);
        for (const n of numbersInPlainText(notice)) aggregates.add(n);
      }
      walkNumbers(data, allowed, { fromStrings: false });
      continue;
    }

    if (call.tool === "get_task") {
      const task = taskOf(data);
      if (!task) continue;
      taskReads += 1;
      addCard(String(task.id ?? ""), String(task.title), String(task.url));
      for (const key of ["boardTitle", "list", "priority"] as const) {
        const value = task[key];
        if (typeof value === "string") {
          names.add(value);
          structureNames.add(value);
        }
      }
      if (Array.isArray(task.labels)) for (const l of task.labels) if (typeof l === "string") names.add(l);
      for (const person of [
        ...(Array.isArray(task.assignees) ? task.assignees : []),
        ...(Array.isArray(task.comments) ? task.comments.map((c) => (isRecord(c) ? c["author"] : null)) : []),
      ]) {
        if (typeof person === "string") {
          names.add(person);
          actorNames.add(person);
        }
      }
      if (typeof task.commentCount === "number") aggregates.add(task.commentCount);
      if (Array.isArray(task.checklist)) {
        // Le socle rend la checklist élément par élément : son total et ses éléments faits sont citables.
        aggregates.add(task.checklist.length);
        aggregates.add(task.checklist.filter((item) => isRecord(item) && item["done"] === true).length);
      }
      if (isRecord(task.checklistProgress)) {
        for (const key of ["total", "done"]) {
          const value = task.checklistProgress[key];
          if (typeof value === "number") aggregates.add(value);
        }
      }
      // Résumé de carte : les nombres écrits dans la description ou les commentaires sont admis.
      walkNumbers(data, allowed, { fromStrings: true });
      continue;
    }

    // Outils de structure (list_boards, list_lists, list_labels) : noms et nombres admis.
    walkNumbers(data, allowed, { fromStrings: false });
    walkNames(data, names);
    walkNames(data, structureNames);
  }

  for (const n of aggregates) allowed.add(n);
  return {
    cards: [...cardByUrl.values()],
    cardByUrl,
    allowedNumbers: allowed,
    aggregateNumbers: aggregates,
    names: [...names].filter((n) => n.trim().length >= 2).sort((a, b) => b.length - a.length),
    actorNames: [...actorNames],
    structureNames: [...structureNames],
    notices,
    encryptedBoardsExcluded,
    requestedBoardEncrypted,
    activityCollections,
    taskReads,
    allEmpty: activityCollections > 0 && emptyCollections === activityCollections && taskReads === 0,
  };
}

function walkNames(value: unknown, into: Set<string>, key = ""): void {
  if (typeof value === "string") {
    if (key === "name" || key === "title") into.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walkNames(item, into, key);
    return;
  }
  if (isRecord(value)) for (const [k, v] of Object.entries(value)) walkNames(v, into, k);
}
