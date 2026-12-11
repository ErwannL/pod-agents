/**
 * Types d'un plan Maestro, de la saisie du modèle jusqu'aux requêtes que le front exécute.
 *
 *   PlanInput (modèle) ──validatePlan──▶ PlanRow[] ──compilePlan──▶ CompiledStep[] (aller)
 *                                            └──────buildUndo──────▶ CompiledStep[] (retour)
 *
 * Un changement (`Change`) reprend le catalogue de `POST /api/cards/bulk` tel quel, à une
 * exception près : les personnes s'appellent `member_ids` (et non `user_ids`) côté modèle, pour
 * qu'aucun argument d'outil ne ressemble à une identité d'exécution. Le compilateur traduit.
 */
import type { CardState } from "../board-data.ts";

export type Placement = "top" | "bottom";

/** Un changement sur une carte, au format du modèle (catalogue bulk, personnes en `member_ids`). */
export type Change =
  | { readonly type: "move"; readonly list_id: number; readonly placement: Placement }
  | { readonly type: "assign"; readonly member_ids: readonly number[] }
  | { readonly type: "unassign"; readonly member_ids: readonly number[] }
  | { readonly type: "labels.add"; readonly label_ids: readonly number[] }
  | { readonly type: "labels.remove"; readonly label_ids: readonly number[] }
  | { readonly type: "labels.set"; readonly label_ids: readonly number[] }
  | { readonly type: "priority.set"; readonly priority_id: number | null }
  | { readonly type: "complexity.set"; readonly complexity: string | null }
  | {
      readonly type: "dates.set";
      readonly start_datetime?: string | null | undefined;
      readonly end_datetime?: string | null | undefined;
      readonly reminder_minutes?: number | null | undefined;
    }
  | { readonly type: "title.prefix"; readonly text: string }
  | { readonly type: "title.suffix"; readonly text: string }
  | { readonly type: "title.replace"; readonly search: string; readonly replace: string }
  | { readonly type: "checklist.addItem"; readonly text: string };

export type ChangeType = Change["type"];

/** Une ligne du plan, validée : ce que l'utilisateur coche ou décoche dans la vue de plan. */
export type PlanRow =
  | {
      readonly index: number;
      readonly action: "create";
      /** Référence provisoire de la carte créée (`new-1`…), résolue par le front à l'exécution. */
      readonly ref: string;
      readonly listId: number;
      readonly title: string;
      readonly description?: string | undefined;
      readonly changes: readonly Change[];
      readonly reason: string;
    }
  | {
      readonly index: number;
      readonly action: "update";
      readonly cardId: number;
      readonly changes: readonly Change[];
      readonly reason: string;
    }
  | {
      readonly index: number;
      readonly action: "archive";
      readonly cardId: number;
      readonly reason: string;
    };

/** Un identifiant connu, ou la référence d'un objet créé plus tôt dans la même exécution. */
export type IdOrRef = number | { readonly ref: string };

/** Opération de `POST /api/cards/bulk`, au format exact d'Orqea. `delete` n'existe pas ici. */
export type BulkOperation =
  | { readonly type: "move"; readonly list_id: IdOrRef; readonly placement: Placement }
  | { readonly type: "assign" | "unassign"; readonly user_ids: readonly number[] }
  | { readonly type: "labels.add" | "labels.remove" | "labels.set"; readonly label_ids: readonly number[] }
  | { readonly type: "priority.set"; readonly priority_id: number | null }
  | { readonly type: "complexity.set"; readonly complexity: string | null }
  | {
      readonly type: "dates.set";
      readonly start_datetime?: string | null;
      readonly end_datetime?: string | null;
      readonly reminder_minutes?: number | null;
    }
  | { readonly type: "title.prefix" | "title.suffix"; readonly text: string }
  | { readonly type: "title.replace"; readonly search: string; readonly replace: string }
  | { readonly type: "checklist.addItem"; readonly text: string };

export interface CreateListBody {
  readonly title: string;
  readonly board_id: number;
}

export interface CreateCardBody {
  readonly title: string;
  readonly list_id: number;
  readonly description?: string;
  readonly start_datetime?: string | null;
  readonly end_datetime?: string | null;
  readonly reminder_minutes?: number | null;
}

export interface BulkBody {
  readonly card_ids: readonly IdOrRef[];
  readonly operations: readonly BulkOperation[];
}

export interface UpdateCardBody {
  readonly position?: number;
  readonly title?: string;
}

/**
 * Une étape : une requête HTTP exacte vers Orqea (aux références près), avec les lignes du plan
 * qu'elle sert. Le front exécute les étapes dans l'ordre, avec le jeton de l'utilisateur.
 */
export type CompiledStep =
  | {
      readonly kind: "create_list";
      /** Référence sous laquelle le front range l'id de la liste créée. */
      readonly ref: string;
      readonly rows: readonly number[];
      readonly request: { readonly method: "POST"; readonly path: string; readonly body: CreateListBody };
    }
  | {
      readonly kind: "create_card";
      readonly ref: string;
      readonly rows: readonly number[];
      readonly request: { readonly method: "POST"; readonly path: string; readonly body: CreateCardBody };
    }
  | {
      readonly kind: "bulk";
      readonly rows: readonly number[];
      /** Ligne du plan de chaque carte, parallèle à `request.body.card_ids` (une carte = une ligne). */
      readonly cardRows: readonly number[];
      readonly request: { readonly method: "POST"; readonly path: string; readonly body: BulkBody };
    }
  | {
      /** Annulation seulement : rétablit la position exacte et le titre d'une carte (`PUT /api/cards/:id`). */
      readonly kind: "update_card";
      readonly rows: readonly number[];
      readonly request: { readonly method: "PUT"; readonly path: string; readonly body: UpdateCardBody };
    };

/** Ce qu'une annulation ne rétablit pas, ligne par ligne. */
export interface IrreversiblePart {
  readonly row: number;
  readonly what: "checklist_items" | "created_card_archived" | "archive_list_created";
  readonly detail: string;
}

export interface UndoPlan {
  readonly windowSeconds: number;
  readonly steps: readonly CompiledStep[];
  readonly irreversible: readonly IrreversiblePart[];
  readonly caveats: readonly string[];
}

/** Compteurs additifs d'un board : l'après d'une sélection = l'avant + la somme des deltas des lignes cochées. */
export interface MetricsVector {
  readonly board: {
    readonly openCards: number;
    readonly overdue: number;
    readonly dueSoon: number;
    readonly unassigned: number;
    readonly noDueDate: number;
  };
  /** Par id de membre (clé chaîne pour le JSON). */
  readonly members: Readonly<Record<string, { readonly openCards: number; readonly overdue: number; readonly dueSoon: number }>>;
}

/** Ce que l'annulation et la recompilation doivent savoir de l'état avant. */
export interface PlanContext {
  readonly boardId: number;
  /** Liste d'archives existante, ou `null` (elle sera créée si une ligne l'exige). */
  readonly archiveList: { readonly id: number; readonly title: string } | null;
  /** Titre de la liste d'archives à créer si besoin. */
  readonly archiveListTitle: string;
  /** État avant de chaque carte existante citée par le plan. */
  readonly before: Readonly<Record<string, CardState>>;
}
