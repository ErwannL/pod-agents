/**
 * Compilateur pur : lignes de plan retenues ──▶ étapes Orqea ordonnées.
 *
 * Ordre des étapes :
 *   1. création de la liste d'archives si une ligne `archive` en a besoin (`POST /api/lists`) ;
 *   2. créations de cartes, dans l'ordre du plan (`POST /api/cards`, dates comprises) ;
 *   3. appels bulk « attributs » : les cartes qui reçoivent exactement la même suite
 *      d'opérations (hors déplacement) partagent un appel ;
 *   4. appels bulk « déplacements » : un appel par (liste cible, placement), cartes dans
 *      l'ordre du plan. Les déplacements viennent en dernier : une règle de board déclenchée
 *      par un déplacement voit la carte déjà à jour.
 *
 * Chaque appel bulk respecte 200 cartes et 20 opérations au plus (`POST /api/cards/bulk`).
 *
 * Chaque étape dit quelles lignes elle sert (`rows`) et, pour un appel bulk, la ligne de chaque
 * carte (`cardRows`, parallèle à `card_ids`) : une case décochée se retire ainsi mécaniquement
 * des étapes, sans recompiler (`selectRows`, `proposal.ts`).
 */
import { LIMITS } from "../limits.ts";
import { WRITE_ROUTES } from "../routes.ts";
import type { BulkOperation, Change, CompiledStep, CreateCardBody, IdOrRef, PlanRow } from "./types.ts";

export const ARCHIVE_LIST_REF = "archive-list";

export interface CompileContext {
  readonly boardId: number;
  /** Liste d'archives existante ; `null` : elle est créée si une ligne `archive` est retenue. */
  readonly archiveList: { readonly id: number } | null;
  readonly archiveListTitle: string;
}

/** Changement du modèle ──▶ opération bulk d'Orqea (`member_ids` ──▶ `user_ids`). */
export function toBulkOperation(c: Change): BulkOperation {
  switch (c.type) {
    case "assign":
    case "unassign":
      return { type: c.type, user_ids: [...c.member_ids] };
    case "labels.add":
    case "labels.remove":
    case "labels.set":
      return { type: c.type, label_ids: [...c.label_ids] };
    case "dates.set": {
      const out: { type: "dates.set"; start_datetime?: string | null; end_datetime?: string | null; reminder_minutes?: number | null } = { type: "dates.set" };
      if (c.start_datetime !== undefined) out.start_datetime = c.start_datetime;
      if (c.end_datetime !== undefined) out.end_datetime = c.end_datetime;
      if (c.reminder_minutes !== undefined) out.reminder_minutes = c.reminder_minutes;
      return out;
    }
    case "move":
      return { type: "move", list_id: c.list_id, placement: c.placement };
    case "priority.set":
      return { type: "priority.set", priority_id: c.priority_id };
    case "complexity.set":
      return { type: "complexity.set", complexity: c.complexity };
    case "title.prefix":
    case "title.suffix":
      return { type: c.type, text: c.text };
    case "title.replace":
      return { type: "title.replace", search: c.search, replace: c.replace };
    case "checklist.addItem":
      return { type: "checklist.addItem", text: c.text };
  }
}

export const refKey = (t: IdOrRef): string => (typeof t === "number" ? `#${t}` : `@${t.ref}`);

/** Découpe une suite en morceaux de taille `n` au plus. */
export function chunk<T>(items: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

interface Group {
  readonly operations: readonly BulkOperation[];
  readonly targets: IdOrRef[];
  /** Ligne de chaque cible, parallèle à `targets`. */
  readonly targetRows: number[];
  readonly rows: number[];
}

/**
 * Regroupe des (cible, opérations) en appels bulk : même suite d'opérations ⇒ même appel.
 * L'ordre des groupes est celui de leur première apparition ; l'ordre des cartes, celui du plan.
 */
export function groupBulk(entries: readonly { target: IdOrRef; operations: readonly BulkOperation[]; row: number }[]): CompiledStep[] {
  const groups = new Map<string, Group>();
  for (const e of entries) {
    if (e.operations.length === 0) continue;
    if (e.operations.length > LIMITS.bulkMaxOperations) {
      throw new Error(`Une carte reçoit ${e.operations.length} opérations : au plus ${LIMITS.bulkMaxOperations} par appel bulk.`);
    }
    const key = JSON.stringify(e.operations);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { operations: e.operations, targets: [], targetRows: [], rows: [] }));
    g.targets.push(e.target);
    g.targetRows.push(e.row);
    if (!g.rows.includes(e.row)) g.rows.push(e.row);
  }
  return [...groups.values()].flatMap((g) => bulkSteps(g.targets, g.targetRows, g.operations));
}

/** Appels bulk de 200 cartes au plus ; `rows` et `cardRows` suivent le découpage. */
function bulkSteps(targets: readonly IdOrRef[], targetRows: readonly number[], operations: readonly BulkOperation[]): CompiledStep[] {
  const rowChunks = chunk(targetRows, LIMITS.bulkMaxCards);
  return chunk(targets, LIMITS.bulkMaxCards).map((ids, k) => {
    const cardRows = rowChunks[k] ?? [];
    return {
      kind: "bulk" as const,
      rows: [...new Set(cardRows)].sort((a, b) => a - b),
      cardRows,
      request: { method: "POST" as const, path: WRITE_ROUTES.bulk, body: { card_ids: ids, operations } },
    };
  });
}

/**
 * Déplacements groupés par (liste, placement). Pour que l'ordre final suive le plan
 * (première ligne au-dessus), les cartes déplacées « en tête » sont envoyées en ordre inverse :
 * Orqea traite `card_ids` dans l'ordre (garantie demandée dans le contrat, §5).
 */
export function groupMoves(entries: readonly { target: IdOrRef; list: IdOrRef; placement: "top" | "bottom"; row: number }[]): CompiledStep[] {
  const groups = new Map<string, { list: IdOrRef; placement: "top" | "bottom"; targets: IdOrRef[]; targetRows: number[] }>();
  for (const e of entries) {
    const key = `${refKey(e.list)}|${e.placement}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { list: e.list, placement: e.placement, targets: [], targetRows: [] }));
    g.targets.push(e.target);
    g.targetRows.push(e.row);
  }
  return [...groups.values()].flatMap((g) => {
    const top = g.placement === "top";
    const ordered = top ? [...g.targets].reverse() : g.targets;
    const orderedRows = top ? [...g.targetRows].reverse() : g.targetRows;
    return bulkSteps(ordered, orderedRows, [{ type: "move", list_id: g.list, placement: g.placement }]);
  });
}

export function compilePlan(rows: readonly PlanRow[], ctx: CompileContext): CompiledStep[] {
  const steps: CompiledStep[] = [];
  const needsArchive = rows.some((r) => r.action === "archive");
  let archiveTarget: IdOrRef | null = ctx.archiveList ? ctx.archiveList.id : null;
  if (needsArchive && archiveTarget === null) {
    archiveTarget = { ref: ARCHIVE_LIST_REF };
    steps.push({
      kind: "create_list",
      ref: ARCHIVE_LIST_REF,
      rows: rows.filter((r) => r.action === "archive").map((r) => r.index),
      request: { method: "POST", path: WRITE_ROUTES.createList, body: { title: ctx.archiveListTitle, board_id: ctx.boardId } },
    });
  }

  const attrEntries: { target: IdOrRef; operations: BulkOperation[]; row: number }[] = [];
  const moveEntries: { target: IdOrRef; list: IdOrRef; placement: "top" | "bottom"; row: number }[] = [];

  for (const row of rows) {
    if (row.action === "create") {
      const body: { -readonly [K in keyof CreateCardBody]: CreateCardBody[K] } = { title: row.title, list_id: row.listId };
      if (row.description !== undefined) body.description = row.description;
      const rest: BulkOperation[] = [];
      for (const c of row.changes) {
        if (c.type === "dates.set") {
          // Les dates d'une carte neuve partent avec sa création (une étape de moins).
          if (c.start_datetime !== undefined) body.start_datetime = c.start_datetime;
          if (c.end_datetime !== undefined) body.end_datetime = c.end_datetime;
          if (c.reminder_minutes !== undefined) body.reminder_minutes = c.reminder_minutes;
        } else {
          rest.push(toBulkOperation(c));
        }
      }
      steps.push({ kind: "create_card", ref: row.ref, rows: [row.index], request: { method: "POST", path: WRITE_ROUTES.createCard, body } });
      attrEntries.push({ target: { ref: row.ref }, operations: rest, row: row.index });
    } else if (row.action === "archive") {
      moveEntries.push({ target: row.cardId, list: archiveTarget as IdOrRef, placement: "top", row: row.index });
    } else {
      const ops: BulkOperation[] = [];
      for (const c of row.changes) {
        if (c.type === "move") moveEntries.push({ target: row.cardId, list: c.list_id, placement: c.placement, row: row.index });
        else ops.push(toBulkOperation(c));
      }
      attrEntries.push({ target: row.cardId, operations: ops, row: row.index });
    }
  }

  steps.push(...groupBulk(attrEntries), ...groupMoves(moveEntries));
  assertBulkLimits(steps);
  return steps;
}

/** Garde-fou : aucune étape ne dépasse les bornes d'Orqea, aucune ne supprime. */
export function assertBulkLimits(steps: readonly CompiledStep[]): void {
  for (const s of steps) {
    if (s.kind !== "bulk") continue;
    const { card_ids, operations } = s.request.body;
    if (card_ids.length < 1 || card_ids.length > LIMITS.bulkMaxCards) throw new Error(`Appel bulk de ${card_ids.length} cartes`);
    if (s.cardRows.length !== card_ids.length) throw new Error("Appel bulk : une ligne par carte attendue (cardRows)");
    if (operations.length < 1 || operations.length > LIMITS.bulkMaxOperations) throw new Error(`Appel bulk de ${operations.length} opérations`);
    if (operations.some((o) => (o as { type: string }).type === "delete")) throw new Error("delete dans un appel bulk");
  }
}
