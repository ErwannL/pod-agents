/**
 * Validation sémantique d'un plan, **avant** tout affichage. Pure : elle reçoit l'état du board
 * lu avec le jeton de l'utilisateur et ne fait aucun appel.
 *
 * Toutes les erreurs sont rendues d'un coup, avec leur chemin, pour que le modèle corrige en une
 * itération. Un id qui n'est pas sur ce board reçoit le même message, qu'il existe ailleurs ou
 * non (aucun indice sur les boards des autres, SEC-05).
 */
import type { CardState, LabelInfo, ListInfo, MemberInfo, PriorityInfo } from "../board-data.js";
import { LIMITS } from "../limits.js";
import type { ValidationIssue } from "../ports.js";
import type { ChangeInput, PlanInput } from "./schema.js";
import { sameCard, simulateRow } from "./simulate.js";
import type { Change, PlanRow } from "./types.js";

export interface PlanBoardState {
  readonly boardId: number;
  readonly lists: readonly ListInfo[];
  readonly labels: readonly LabelInfo[];
  readonly priorities: readonly PriorityInfo[];
  readonly members: readonly MemberInfo[];
  readonly cards: readonly CardState[];
  readonly complexities: readonly string[];
}

export interface SimulatedRow {
  readonly before: CardState | null;
  readonly after: CardState;
}

export interface ValidatedPlan {
  readonly boardId: number;
  readonly title: string;
  readonly summary: string;
  readonly rows: readonly PlanRow[];
  readonly sims: readonly SimulatedRow[];
  /** Id de la liste d'archives, ou -1 si le plan doit la créer. */
  readonly archiveListId: number;
  /** Listes, liste d'archives à créer comprise (id -1), pour chiffrer l'après. */
  readonly simLists: readonly ListInfo[];
}

export type PlanValidation = { readonly ok: true; readonly plan: ValidatedPlan } | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

const CREATE_ALLOWED = new Set<Change["type"]>(["assign", "labels.add", "labels.set", "priority.set", "complexity.set", "dates.set", "checklist.addItem"]);

const NOT_ON_BOARD = "n'appartient pas à ce board (utilisez uniquement les ids rendus par vos outils pour ce board).";

/** Date ISO normalisée en UTC ; `null` et `undefined` sont conservés. */
function normDate<T extends string | null | undefined>(v: T): T {
  return (typeof v === "string" ? new Date(v).toISOString() : v) as T;
}

function normalizeChange(c: ChangeInput): Change {
  if (c.type === "dates.set") {
    const out: { type: "dates.set"; start_datetime?: string | null; end_datetime?: string | null; reminder_minutes?: number | null } = { type: "dates.set" };
    if (c.start_datetime !== undefined) out.start_datetime = normDate(c.start_datetime);
    if (c.end_datetime !== undefined) out.end_datetime = normDate(c.end_datetime);
    if (c.reminder_minutes !== undefined) out.reminder_minutes = c.reminder_minutes;
    return out;
  }
  return c as Change;
}

export const DEFAULT_ARCHIVE_TITLE = "Archives";

export type IssuePush = (path: string, code: string, message: string) => void;

/**
 * Vérifie qu'un changement ne cite que des objets du board (listes, membres, étiquettes,
 * priorités), des complexités du catalogue et aucune échéance passée. Partagé par les plans et
 * les actions de règle.
 */
export function makeChangeChecker(
  state: Pick<PlanBoardState, "lists" | "labels" | "priorities" | "members" | "complexities">,
  now: Date,
  push: IssuePush,
): (c: ChangeInput, path: string) => void {
  const listIds = new Set(state.lists.map((l) => l.id));
  const labelIds = new Set(state.labels.map((l) => l.id));
  const priorityIds = new Set(state.priorities.map((p) => p.id));
  const memberIds = new Set(state.members.map((m) => m.id));
  return (c, path) => {
    switch (c.type) {
      case "move":
        if (!listIds.has(c.list_id)) push(`${path}.list_id`, "unknown_list", `La liste ${c.list_id} ${NOT_ON_BOARD}`);
        break;
      case "assign":
      case "unassign":
        c.member_ids.forEach((m, k) => {
          if (!memberIds.has(m)) push(`${path}.member_ids[${k}]`, "unknown_member", `Le membre ${m} ${NOT_ON_BOARD}`);
        });
        break;
      case "labels.add":
      case "labels.remove":
      case "labels.set":
        c.label_ids.forEach((l, k) => {
          if (!labelIds.has(l)) push(`${path}.label_ids[${k}]`, "unknown_label", `L'étiquette ${l} ${NOT_ON_BOARD}`);
        });
        break;
      case "priority.set":
        if (c.priority_id !== null && !priorityIds.has(c.priority_id)) {
          push(`${path}.priority_id`, "unknown_priority", `La priorité ${c.priority_id} ${NOT_ON_BOARD}`);
        }
        break;
      case "complexity.set":
        if (c.complexity !== null && !state.complexities.includes(c.complexity)) {
          push(`${path}.complexity`, "unknown_complexity", `Complexité inconnue ; valeurs admises : ${state.complexities.join(", ")} ou null.`);
        }
        break;
      case "dates.set":
        if (c.start_datetime === undefined && c.end_datetime === undefined && c.reminder_minutes === undefined) {
          push(path, "empty_dates", "dates.set doit fixer au moins start_datetime, end_datetime ou reminder_minutes.");
        }
        if (typeof c.end_datetime === "string" && Date.parse(c.end_datetime) < now.getTime()) {
          push(`${path}.end_datetime`, "past_due_date", `Échéance dans le passé (nous sommes le ${now.toISOString()}).`);
        }
        break;
      default:
        break;
    }
  };
}

export function validatePlan(input: PlanInput, state: PlanBoardState, now: Date): PlanValidation {
  const issues: ValidationIssue[] = [];
  const push = (path: string, code: string, message: string) => issues.push({ path, code, message });

  if (input.boardId !== state.boardId) push("boardId", "board_mismatch", "Le plan doit viser le board lu.");

  const listById = new Map(state.lists.map((l) => [l.id, l]));
  const cardById = new Map(state.cards.map((c) => [c.id, c]));
  const archive = state.lists.find((l) => l.kind === "archive");
  const archiveListId = archive?.id ?? -1;
  const simLists: ListInfo[] = archive
    ? [...state.lists]
    : [...state.lists, { id: -1, title: DEFAULT_ARCHIVE_TITLE, position: Number.MAX_SAFE_INTEGER, kind: "archive" }];

  const creations = input.operations.filter((o) => o.action === "create").length;
  if (creations > LIMITS.maxCreations) {
    push(
      "operations",
      "too_many_creations",
      `Au plus ${LIMITS.maxCreations} cartes créées par plan (${creations} demandées) : proposez un découpage en deux temps.`,
    );
  }

  const checkChange = makeChangeChecker(state, now, push);

  /** Conflits à l'intérieur d'une même ligne. */
  const checkConflicts = (changes: readonly ChangeInput[], path: string) => {
    if (changes.filter((c) => c.type === "move").length > 1) {
      push(`${path}.changes`, "multiple_moves", "Un seul déplacement par carte et par plan.");
    }
    const assigned = new Set(changes.flatMap((c) => (c.type === "assign" ? c.member_ids : [])));
    const unassigned = changes.flatMap((c) => (c.type === "unassign" ? c.member_ids : []));
    if (unassigned.some((m) => assigned.has(m))) {
      push(`${path}.changes`, "conflicting_changes", "Le même membre est assigné et désassigné dans la même opération.");
    }
    const added = new Set(changes.flatMap((c) => (c.type === "labels.add" ? c.label_ids : [])));
    const removed = changes.flatMap((c) => (c.type === "labels.remove" ? c.label_ids : []));
    if (removed.some((l) => added.has(l))) {
      push(`${path}.changes`, "conflicting_changes", "La même étiquette est ajoutée et retirée dans la même opération.");
    }
  };

  /** Le déplacement dans la même liste a-t-il un effet (la carte n'est pas déjà à ce bout) ? */
  const sameListMoveHasEffect = (card: CardState, placement: "top" | "bottom") => {
    const positions = state.cards.filter((c) => c.listId === card.listId && c.id !== card.id).map((c) => c.position);
    if (positions.length === 0) return false;
    return placement === "top" ? card.position > Math.min(...positions) : card.position < Math.max(...positions);
  };

  const rows: PlanRow[] = [];
  const sims: SimulatedRow[] = [];
  const seenCards = new Map<number, number>();
  const createdPerList = new Map<number, number>();
  let createIndex = 0;

  input.operations.forEach((op, i) => {
    const path = `operations[${i}]`;
    const before = issues.length;

    if (op.action === "create") {
      const list = listById.get(op.listId);
      if (!list) push(`${path}.listId`, "unknown_list", `La liste ${op.listId} ${NOT_ON_BOARD}`);
      else if (list.kind === "archive") push(`${path}.listId`, "create_in_archive", "Ne créez pas de carte dans la liste d'archives.");
      op.changes.forEach((c, j) => {
        const cp = `${path}.changes[${j}]`;
        if (!CREATE_ALLOWED.has(c.type)) {
          push(
            cp,
            "invalid_in_create",
            `${c.type} n'a pas de sens sur une carte créée : la liste se donne par listId, le titre par title ; types admis : ${[...CREATE_ALLOWED].join(", ")}.`,
          );
        }
        checkChange(c, cp);
      });
      checkConflicts(op.changes, path);
      if (issues.length > before) return;
      createIndex += 1;
      const row: PlanRow = {
        index: i,
        action: "create",
        ref: `new-${createIndex}`,
        listId: op.listId,
        title: op.title,
        ...(op.description !== undefined ? { description: op.description } : {}),
        changes: op.changes.map(normalizeChange),
        reason: op.reason,
      };
      const pos = state.cards.filter((c) => c.listId === op.listId).length + (createdPerList.get(op.listId) ?? 0);
      createdPerList.set(op.listId, (createdPerList.get(op.listId) ?? 0) + 1);
      const sim = simulateRow(row, null, archiveListId, pos);
      if (sim.after.startAt && sim.after.dueAt && Date.parse(sim.after.startAt) > Date.parse(sim.after.dueAt)) {
        push(path, "start_after_due", "Le début est après l'échéance.");
        return;
      }
      rows.push(row);
      sims.push(sim);
      return;
    }

    const card = cardById.get(op.cardId);
    if (!card) {
      push(`${path}.cardId`, "unknown_card", `La carte ${op.cardId} ${NOT_ON_BOARD}`);
      return;
    }
    const first = seenCards.get(op.cardId);
    if (first !== undefined) {
      push(`${path}.cardId`, "duplicate_card", `La carte ${op.cardId} est déjà traitée par l'opération ${first} : regroupez ses changements en une seule opération.`);
      return;
    }
    seenCards.set(op.cardId, i);

    if (op.action === "archive") {
      if (listById.get(card.listId)?.kind === "archive") {
        push(path, "no_effect", `La carte ${op.cardId} est déjà dans la liste d'archives.`);
        return;
      }
      const row: PlanRow = { index: i, action: "archive", cardId: op.cardId, reason: op.reason };
      rows.push(row);
      sims.push(simulateRow(row, card, archiveListId));
      return;
    }

    op.changes.forEach((c, j) => checkChange(c, `${path}.changes[${j}]`));
    checkConflicts(op.changes, path);
    if (issues.length > before) return;
    const row: PlanRow = { index: i, action: "update", cardId: op.cardId, changes: op.changes.map(normalizeChange), reason: op.reason };
    const sim = simulateRow(row, card, archiveListId);
    const move = row.changes.find((c): c is Extract<Change, { type: "move" }> => c.type === "move");
    const moveEffect = move ? move.list_id !== card.listId || sameListMoveHasEffect(card, move.placement) : false;
    const checklistEffect = row.changes.some((c) => c.type === "checklist.addItem");
    if (!moveEffect && !checklistEffect && sameCard(card, { ...sim.after, listId: card.listId })) {
      push(path, "no_effect", `L'opération ne change rien à la carte ${op.cardId} : retirez-la du plan.`);
      return;
    }
    if (sim.after.startAt && sim.after.dueAt && Date.parse(sim.after.startAt) > Date.parse(sim.after.dueAt)) {
      push(path, "start_after_due", "Après ce changement, le début serait après l'échéance.");
      return;
    }
    rows.push(row);
    sims.push(sim);
  });

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    plan: { boardId: input.boardId, title: input.title, summary: input.summary, rows, sims, archiveListId, simLists },
  };
}
