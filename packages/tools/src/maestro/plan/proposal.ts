/**
 * La proposition de plan : UNE proposition `@pod/proposals` par plan.
 *
 *   call = POST /api/cards/plan        (route à créer dans Orqea : tout le plan en une transaction)
 *   operation = "board.plan"
 *   body = PlanBody (ci-dessous)       (20 000 octets au plus : MAX_PROPOSAL_BODY_BYTES)
 *
 * Le corps porte tout ce dont le front a besoin, sans relire le board :
 * - `rows` : une ligne par carte (case à cocher), avec sa raison, ses changements et son delta de
 *   chiffres ; `selectedRows` : les lignes cochées (toutes au départ ; le front ne peut qu'en retirer) ;
 * - `steps` : les requêtes de l'aller vers les routes publiques EXISTANTES (`POST /api/lists`,
 *   `POST /api/cards`, `POST /api/cards/bulk`), dans l'ordre, chaque carte marquée de sa ligne ;
 * - `undo` : les requêtes du retour (10 minutes), ce qui ne s'annule pas, les réserves ;
 * - `metrics`, `names` : chiffres avant/après et libellés des ids cités.
 *
 * Exécution par le front, après « Appliquer » :
 * 1. `POST /api/cards/plan` avec le corps (lignes décochées retirées de `selectedRows`) : Orqea
 *    applique les étapes des lignes cochées en une transaction ;
 * 2. tant que cette route n'existe pas (404, 405 ou 501), comportement par défaut : le front rejoue
 *    `selectRows(body, selectedRows).steps` une à une sur les routes existantes, s'arrête à la
 *    première en échec et propose aussitôt l'annulation de ce qui est passé.
 * Chaque requête porte `X-Orqea-Agent: <proposal.agentId>` et `X-Orqea-Agent-Proposal: <proposal.id>`
 * (SEC-15). Le Pod n'exécute jamais rien.
 */
import { MAX_PROPOSAL_BODY_BYTES, defineOperation } from "@pod/proposals";
import { z } from "zod";
import type { BoardSnapshot, CardState } from "../board-data.ts";
import { LIMITS } from "../limits.ts";
import { WRITE_ROUTES } from "../routes.ts";
import { compilePlan } from "./compile.ts";
import { boardMetrics, rowDelta } from "./metrics.ts";
import { buildUndo } from "./undo.ts";
import { DEFAULT_ARCHIVE_TITLE, type ValidatedPlan } from "./validate.ts";
import type { Change, CompiledStep, MetricsVector, PlanContext, PlanRow, UndoPlan } from "./types.ts";

/** En-têtes de traçabilité (SEC-15) que le front joint à chaque requête de l'aller et du retour. */
export const MAESTRO_AGENT_HEADER = "X-Orqea-Agent";
export const MAESTRO_PROPOSAL_HEADER = "X-Orqea-Agent-Proposal";

type BoardCounters = MetricsVector["board"];
type MemberCounters = MetricsVector["members"][string];

/** Delta de chiffres d'une ligne, creux : seuls les compteurs qui changent y figurent. */
export interface MetricsDelta {
  readonly board?: Partial<BoardCounters>;
  readonly members?: Readonly<Record<string, Partial<MemberCounters>>>;
}

/** Une ligne du plan, telle que la vue de plan l'affiche (une case à cocher). */
export interface ProposalRow {
  readonly index: number;
  readonly action: PlanRow["action"];
  readonly cardId: number | null;
  readonly ref: string | null;
  /** Titre de la carte avant le plan (ou titre de la carte créée). */
  readonly cardTitle: string;
  readonly listId: number | null;
  readonly description?: string | undefined;
  readonly changes: readonly Change[];
  readonly reason: string;
  /** Faux si une partie de la ligne survit à l'annulation (voir `undo.irreversible`). */
  readonly reversible: boolean;
  /** Après d'une sélection = `metrics.before` + Σ deltas des lignes cochées. */
  readonly metricsDelta: MetricsDelta;
}

/** Corps de `POST /api/cards/plan` : ce que montre la vue de plan est ce qui part. */
export interface PlanBody {
  readonly format: "maestro.plan";
  readonly version: 1;
  readonly board: { readonly id: number; readonly title: string };
  /** Titre et résumé écrits par le modèle. */
  readonly title: string;
  readonly summary: string;
  readonly rows: readonly ProposalRow[];
  /** Lignes cochées (toutes au départ). Le front ne peut qu'en retirer. */
  readonly selectedRows: readonly number[];
  /** Étapes de l'aller pour toutes les lignes ; `selectRows` pour une sélection. */
  readonly steps: readonly CompiledStep[];
  readonly undo: UndoPlan;
  readonly metrics: {
    readonly horizonDays: number;
    readonly before: MetricsVector;
    readonly after: MetricsVector;
    /** Board trop grand pour être lu en entier : chiffres partiels. */
    readonly partial: boolean;
  };
  /** Libellés des ids cités par le plan (et des membres chiffrés). */
  readonly names: {
    readonly lists: Readonly<Record<string, string>>;
    readonly labels: Readonly<Record<string, string>>;
    readonly priorities: Readonly<Record<string, string>>;
    readonly members: Readonly<Record<string, string>>;
  };
  readonly execution: {
    /** Route transactionnelle (à créer dans Orqea). */
    readonly route: "POST /api/cards/plan";
    /** Sans elle : étapes une à une, arrêt à la première en échec, annulation proposée aussitôt. */
    readonly fallback: "sequential_stop_on_error";
  };
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

const BOARD_KEYS = ["openCards", "overdue", "dueSoon", "unassigned", "noDueDate"] as const;
const MEMBER_KEYS = ["openCards", "overdue", "dueSoon"] as const;

/** Ne garde que les compteurs non nuls d'un delta. */
export function sparseDelta(d: MetricsVector): MetricsDelta {
  const board: Partial<Record<(typeof BOARD_KEYS)[number], number>> = {};
  for (const k of BOARD_KEYS) if (d.board[k] !== 0) board[k] = d.board[k];
  const members: Record<string, Partial<Record<(typeof MEMBER_KEYS)[number], number>>> = {};
  for (const [id, m] of Object.entries(d.members)) {
    const out: Partial<Record<(typeof MEMBER_KEYS)[number], number>> = {};
    for (const k of MEMBER_KEYS) if (m[k] !== 0) out[k] = m[k];
    if (Object.keys(out).length > 0) members[id] = out;
  }
  return { ...(Object.keys(board).length > 0 ? { board } : {}), ...(Object.keys(members).length > 0 ? { members } : {}) };
}

/** Additionne des deltas creux à un vecteur complet. */
export function addDeltas(base: MetricsVector, deltas: readonly MetricsDelta[]): MetricsVector {
  type Mutable<T> = { -readonly [K in keyof T]: T[K] };
  const board: Mutable<BoardCounters> = { ...base.board };
  const members: Record<string, Mutable<MemberCounters>> = Object.fromEntries(Object.entries(base.members).map(([k, m]) => [k, { ...m }]));
  for (const d of deltas) {
    for (const k of BOARD_KEYS) board[k] += d.board?.[k] ?? 0;
    for (const [id, m] of Object.entries(d.members ?? {})) {
      const t = (members[id] ??= { openCards: 0, overdue: 0, dueSoon: 0 });
      for (const k of MEMBER_KEYS) t[k] += m[k] ?? 0;
    }
  }
  return { board, members };
}

const pick = (items: readonly { id: number; title?: string; name?: string }[], ids: ReadonlySet<number>) =>
  Object.fromEntries(items.filter((i) => ids.has(i.id)).map((i) => [String(i.id), i.title ?? i.name ?? ""]));

/** Assemble le corps d'un plan validé. Pure : aucune lecture, aucune écriture. */
export function buildPlanBody(args: { now: Date; plan: ValidatedPlan; snapshot: BoardSnapshot }): PlanBody {
  const { plan, snapshot, now } = args;
  const archive = snapshot.lists.find((l) => l.kind === "archive");
  const before: Record<string, CardState> = {};
  for (const s of plan.sims) if (s.before) before[String(s.before.id)] = s.before;
  const context: PlanContext = {
    boardId: plan.boardId,
    archiveList: archive ? { id: archive.id, title: archive.title } : null,
    archiveListTitle: DEFAULT_ARCHIVE_TITLE,
    before,
  };
  const horizonDays = LIMITS.dueSoonDays;
  const metricsBefore = boardMetrics(snapshot.cards, snapshot.lists, snapshot.members.map((m) => m.id), now, horizonDays);
  const undo = buildUndo(plan.rows, context);
  const irreversibleRows = new Set(undo.irreversible.map((p) => p.row));
  const rows: ProposalRow[] = plan.rows.map((row, k) => {
    const sim = plan.sims[k];
    if (!sim) throw new Error("simulation manquante");
    return {
      index: row.index,
      action: row.action,
      cardId: row.action === "create" ? null : row.cardId,
      ref: row.action === "create" ? row.ref : null,
      cardTitle: (row.action === "create" ? row.title : (sim.before?.title ?? "")).slice(0, LIMITS.maxTitleLength),
      listId: row.action === "create" ? row.listId : (sim.before?.listId ?? null),
      ...(row.action === "create" && row.description !== undefined ? { description: row.description } : {}),
      changes: row.action === "archive" ? [] : row.changes,
      reason: row.reason,
      reversible: !irreversibleRows.has(row.index),
      metricsDelta: sparseDelta(rowDelta(sim.before, sim.after, plan.simLists, now, horizonDays)),
    };
  });
  const steps = compilePlan(plan.rows, context);

  // Libellés : seulement ce que le plan cite, plus les membres chiffrés.
  const lists = new Set<number>();
  const labels = new Set<number>();
  const priorities = new Set<number>();
  const members = new Set<number>(snapshot.members.map((m) => m.id));
  if (archive) lists.add(archive.id);
  for (const r of rows) {
    if (r.listId !== null) lists.add(r.listId);
    for (const c of r.changes) {
      if (c.type === "move") lists.add(c.list_id);
      if (c.type === "labels.add" || c.type === "labels.remove" || c.type === "labels.set") c.label_ids.forEach((id) => labels.add(id));
      if (c.type === "priority.set" && c.priority_id !== null) priorities.add(c.priority_id);
      if (c.type === "assign" || c.type === "unassign") c.member_ids.forEach((id) => members.add(id));
    }
  }
  for (const c of Object.values(before)) {
    lists.add(c.listId);
    c.labelIds.forEach((id) => labels.add(id));
    if (c.priorityId !== null) priorities.add(c.priorityId);
  }

  return {
    format: "maestro.plan",
    version: 1,
    board: snapshot.board,
    title: plan.title,
    summary: plan.summary,
    rows,
    selectedRows: rows.map((r) => r.index),
    steps,
    undo,
    metrics: {
      horizonDays,
      before: metricsBefore,
      after: addDeltas(metricsBefore, rows.map((r) => r.metricsDelta)),
      partial: snapshot.truncated,
    },
    names: {
      lists: pick(snapshot.lists, lists),
      labels: pick(snapshot.labels, labels),
      priorities: pick(snapshot.priorities, priorities),
      members: pick(snapshot.members, members),
    },
    execution: { route: "POST /api/cards/plan", fallback: "sequential_stop_on_error" },
  };
}

/** Taille du corps telle que `parseProposal` la mesure (JSON, UTF-8). */
export function planBodyBytes(body: PlanBody): number {
  return Buffer.byteLength(JSON.stringify(body), "utf8");
}

/** Le corps tient-il dans une proposition (`MAX_PROPOSAL_BODY_BYTES` de `@pod/proposals`) ? */
export function fitsInProposal(body: PlanBody): boolean {
  return planBodyBytes(body) <= MAX_PROPOSAL_BODY_BYTES;
}

// ---------------------------------------------------------------------------
// Cases décochées : simple filtre des étapes, sans recompiler ni relire le board
// ---------------------------------------------------------------------------

function filterSteps(steps: readonly CompiledStep[], keep: ReadonlySet<number>): CompiledStep[] {
  const out: CompiledStep[] = [];
  for (const s of steps) {
    const rows = s.rows.filter((r) => keep.has(r));
    if (rows.length === 0) continue;
    if (s.kind !== "bulk") {
      out.push({ ...s, rows });
      continue;
    }
    const idx = s.cardRows.flatMap((r, i) => (keep.has(r) ? [i] : []));
    out.push({
      ...s,
      rows,
      cardRows: idx.map((i) => s.cardRows[i]!),
      request: { ...s.request, body: { ...s.request.body, card_ids: idx.map((i) => s.request.body.card_ids[i]!) } },
    });
  }
  return out;
}

/**
 * Étapes, annulation et chiffres des seules lignes cochées. Règle à reproduire telle quelle par le
 * front (et par `POST /api/cards/plan`) :
 * - une étape `create_list` est gardée si l'une de ses `rows` est cochée ;
 * - `create_card` et `update_card` : gardées si leur ligne est cochée ;
 * - `bulk` : on garde les `card_ids` dont la ligne (`cardRows`, même rang) est cochée ; l'étape
 *   disparaît s'il n'en reste aucune ;
 * - à l'exécution, une `create_list` dont la `ref` est déjà résolue est sautée (`resolveStep`).
 */
export function selectRows(
  body: Pick<PlanBody, "steps" | "undo" | "rows" | "metrics">,
  selected: readonly number[],
): { steps: CompiledStep[]; undo: UndoPlan; metricsAfter: MetricsVector } {
  const keep = new Set(selected);
  return {
    steps: filterSteps(body.steps, keep),
    undo: { ...body.undo, steps: filterSteps(body.undo.steps, keep), irreversible: body.undo.irreversible.filter((p) => keep.has(p.row)) },
    metricsAfter: addDeltas(
      body.metrics.before,
      body.rows.filter((r) => keep.has(r.index)).map((r) => r.metricsDelta),
    ),
  };
}

// ---------------------------------------------------------------------------
// Opération `board.plan` (@pod/proposals)
// ---------------------------------------------------------------------------

const posInt = z.number().int().positive();
const rowIndex = z.number().int().min(0).max(LIMITS.maxOperations - 1);
const refName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const idOrRef = z.union([posInt, z.strictObject({ ref: refName })]);
const notDelete = (o: { type: string }) => o.type !== "delete";
const bulkOperation = z.looseObject({ type: z.string().min(1).max(40) }).refine(notDelete, "delete est interdit");

const stepSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("create_list"),
    ref: refName,
    rows: z.array(rowIndex).min(1),
    request: z.strictObject({
      method: z.literal("POST"),
      path: z.literal(WRITE_ROUTES.createList),
      body: z.strictObject({ title: z.string().min(1).max(LIMITS.maxTitleLength), board_id: posInt }),
    }),
  }),
  z.strictObject({
    kind: z.literal("create_card"),
    ref: refName,
    rows: z.array(rowIndex).length(1),
    request: z.strictObject({
      method: z.literal("POST"),
      path: z.literal(WRITE_ROUTES.createCard),
      body: z.strictObject({
        title: z.string().min(1).max(LIMITS.maxTitleLength),
        list_id: posInt,
        description: z.string().max(LIMITS.maxDescriptionLength).optional(),
        start_datetime: z.string().nullable().optional(),
        end_datetime: z.string().nullable().optional(),
        reminder_minutes: z.number().int().nullable().optional(),
      }),
    }),
  }),
  z.strictObject({
    kind: z.literal("bulk"),
    rows: z.array(rowIndex).min(1),
    cardRows: z.array(rowIndex).min(1).max(LIMITS.bulkMaxCards),
    request: z.strictObject({
      method: z.literal("POST"),
      path: z.literal(WRITE_ROUTES.bulk),
      body: z.strictObject({
        card_ids: z.array(idOrRef).min(1).max(LIMITS.bulkMaxCards),
        operations: z.array(bulkOperation).min(1).max(LIMITS.bulkMaxOperations),
      }),
    }),
  }),
  z.strictObject({
    kind: z.literal("update_card"),
    rows: z.array(rowIndex).length(1),
    request: z.strictObject({
      method: z.literal("PUT"),
      path: z.string().regex(/^\/api\/cards\/\d{1,15}$/),
      body: z.strictObject({ position: z.number().int().min(0).optional(), title: z.string().max(LIMITS.maxTitleLength).optional() }),
    }),
  }),
]);

const counters = <K extends string>(keys: readonly K[]) => z.strictObject(Object.fromEntries(keys.map((k) => [k, z.number().int()])) as Record<K, z.ZodNumber>);
const metricsVector = z.strictObject({ board: counters(BOARD_KEYS), members: z.record(z.string(), counters(MEMBER_KEYS)) });
const metricsDelta = z.strictObject({
  board: counters(BOARD_KEYS).partial().optional(),
  members: z.record(z.string(), counters(MEMBER_KEYS).partial()).optional(),
});
const labelMap = z.record(z.string().regex(/^\d{1,15}$/), z.string());

/** Schéma du corps de `POST /api/cards/plan` : ce que `buildProposal` revalide avant affichage. */
export const planBodySchema = z
  .strictObject({
    format: z.literal("maestro.plan"),
    version: z.literal(1),
    board: z.strictObject({ id: posInt, title: z.string() }),
    title: z.string().min(1).max(120),
    summary: z.string().min(1).max(LIMITS.maxSummaryLength),
    rows: z
      .array(
        z.strictObject({
          index: rowIndex,
          action: z.enum(["create", "update", "archive"]),
          cardId: posInt.nullable(),
          ref: refName.nullable(),
          cardTitle: z.string().max(LIMITS.maxTitleLength),
          listId: posInt.nullable(),
          description: z.string().max(LIMITS.maxDescriptionLength).optional(),
          changes: z.array(z.looseObject({ type: z.string().min(1).max(40) }).refine(notDelete, "delete est interdit")).max(LIMITS.maxChangesPerCard),
          reason: z.string().min(1).max(LIMITS.maxReasonLength),
          reversible: z.boolean(),
          metricsDelta,
        }),
      )
      .min(1)
      .max(LIMITS.maxOperations),
    selectedRows: z.array(rowIndex).max(LIMITS.maxOperations),
    steps: z.array(stepSchema).min(1),
    undo: z.strictObject({
      windowSeconds: z.number().int().positive(),
      steps: z.array(stepSchema),
      irreversible: z.array(z.strictObject({ row: rowIndex, what: z.enum(["checklist_items", "created_card_archived", "archive_list_created"]), detail: z.string() })),
      caveats: z.array(z.string()),
    }),
    metrics: z.strictObject({ horizonDays: z.number().int().positive(), before: metricsVector, after: metricsVector, partial: z.boolean() }),
    names: z.strictObject({ lists: labelMap, labels: labelMap, priorities: labelMap, members: labelMap }),
    execution: z.strictObject({ route: z.literal("POST /api/cards/plan"), fallback: z.literal("sequential_stop_on_error") }),
  })
  .superRefine((b, ctx) => {
    const indexes = new Set(b.rows.map((r) => r.index));
    for (const i of b.selectedRows) if (!indexes.has(i)) ctx.addIssue({ code: "custom", path: ["selectedRows"], message: `ligne ${i} inconnue` });
    const check = (steps: readonly z.output<typeof stepSchema>[], where: "steps" | "undo", forbidden: string) =>
      steps.forEach((s, k) => {
        if (s.kind === forbidden) ctx.addIssue({ code: "custom", path: [where, k], message: `étape ${s.kind} interdite ici` });
        if (s.kind === "bulk" && s.cardRows.length !== s.request.body.card_ids.length) {
          ctx.addIssue({ code: "custom", path: [where, k, "cardRows"], message: "une ligne par carte" });
        }
      });
    check(b.steps, "steps", "update_card");
    check(b.undo.steps, "undo", "create_card");
  });

/** Résumé affiché sur la carte de confirmation (et rendu au modèle par le registre), 500 caractères au plus. */
export function planSummary(body: PlanBody, locale: string): string {
  const en = locale.startsWith("en");
  const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
  const count = (a: string) => body.rows.filter((r) => r.action === a).length;
  const [c, u, a] = [count("create"), count("update"), count("archive")];
  const b = body.metrics.before.board;
  const f = body.metrics.after.board;
  const boardLabels: Record<(typeof BOARD_KEYS)[number], [string, string]> = {
    overdue: ["en retard", "overdue"],
    unassigned: ["sans responsable", "unassigned"],
    noDueDate: ["sans échéance", "no due date"],
    dueSoon: ["échéance proche", "due soon"],
    openCards: ["cartes ouvertes", "open cards"],
  };
  const boardMoves = (["overdue", "unassigned", "noDueDate", "dueSoon", "openCards"] as const)
    .filter((k) => b[k] !== f[k])
    .map((k) => `${boardLabels[k][en ? 1 : 0]} ${b[k]} → ${f[k]}`);
  const memberMoves = Object.keys(body.metrics.after.members)
    .map((id) => ({ id, from: body.metrics.before.members[id]?.openCards ?? 0, to: body.metrics.after.members[id]?.openCards ?? 0 }))
    .filter((m) => m.from !== m.to)
    .map((m) => `${clip(body.names.members[m.id] ?? `#${m.id}`, 30)} ${m.from} → ${m.to}`);
  const partial = body.rows.filter((r) => !r.reversible).length;
  const parts = en
    ? [
        `Plan "${clip(body.title, 120)}" (board "${clip(body.board.title, 60)}"): ${body.rows.length} operation(s) — ${c} creation(s), ${u} update(s), ${a} archive(s).`,
        boardMoves.length ? `${boardMoves.join(", ")}.` : "",
        memberMoves.length ? `Workload (open cards): ${memberMoves.join(", ")}.` : "",
        partial ? `${partial} row(s) not fully undoable.` : "",
        `Undo available for ${LIMITS.undoWindowSeconds / 60} min after applying.`,
      ]
    : [
        `Plan « ${clip(body.title, 120)} » (board « ${clip(body.board.title, 60)} ») : ${body.rows.length} opération(s) — ${c} création(s), ${u} modification(s), ${a} archivage(s).`,
        boardMoves.length ? `${boardMoves.join(", ")}.` : "",
        memberMoves.length ? `Charge (cartes ouvertes) : ${memberMoves.join(", ")}.` : "",
        partial ? `${partial} ligne(s) ne s'annulent pas entièrement.` : "",
        `Annulable ${LIMITS.undoWindowSeconds / 60} min après application.`,
      ];
  let text = parts.filter(Boolean).join(" ");
  // Trop long : la charge par membre part d'abord, puis on coupe.
  if (text.length > 500) text = parts.filter((p, i) => p && i !== 2).join(" ");
  return clip(text, 500);
}

/** L'opération proposée pour un plan : un seul appel, exécuté par le front après confirmation. */
export const PLAN_OPERATION = defineOperation({
  key: "board.plan",
  method: "POST",
  path: WRITE_ROUTES.plan,
  body: planBodySchema,
  summary: (_params: Record<string, never>, body: z.output<typeof planBodySchema>, locale: string) => planSummary(body as PlanBody, locale),
});
