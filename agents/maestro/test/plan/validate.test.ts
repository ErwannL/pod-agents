import { describe, expect, it } from "vitest";
import type { CardState, ListInfo } from "../../../../packages/tools/src/maestro/board-data.ts";
import { classifyList } from "../../../../packages/tools/src/maestro/board-data.ts";
import { LIMITS } from "../../../../packages/tools/src/maestro/limits.ts";
import type { ValidationIssue } from "../../../../packages/tools/src/maestro/ports.ts";
import { proposePlanSchema, schemaIssues } from "../../../../packages/tools/src/maestro/plan/schema.ts";
import { validatePlan, type PlanBoardState } from "../../../../packages/tools/src/maestro/plan/validate.ts";

const NOW = new Date("2026-12-10T09:00:00.000Z");
const FUTURE = "2027-01-15T17:00:00+01:00";

const list = (id: number, title: string, position: number): ListInfo => ({ id, title, position, kind: classifyList(title) });
const card = (id: number, listId: number, position: number, extra: Partial<CardState> = {}): CardState => ({
  id,
  title: `Carte ${id}`,
  listId,
  position,
  assigneeIds: [],
  labelIds: [],
  priorityId: null,
  complexity: null,
  startAt: null,
  dueAt: null,
  reminderMinutes: null,
  checklist: null,
  done: null,
  ...extra,
});

/** Board 1 (le nôtre). Les ids 9xx appartiennent à un autre board : jamais dans cet état. */
const STATE: PlanBoardState = {
  boardId: 1,
  lists: [list(10, "À faire", 0), list(11, "En cours", 1), list(12, "Fait", 2), list(13, "Archives", 3)],
  labels: [{ id: 20, title: "Urgent" }, { id: 21, title: "Livré" }],
  priorities: [{ id: 30, title: "Haute" }],
  members: [{ id: 40, name: "Paul" }, { id: 41, name: "Léa" }],
  cards: [
    card(100, 10, 0, { assigneeIds: [40] }),
    card(101, 10, 1),
    card(102, 11, 0, { labelIds: [20] }),
    card(103, 13, 0),
  ],
  complexities: ["light", "medium", "high"],
};

/** Comme l'outil : schéma, puis validation sémantique. */
function check(raw: unknown, state: PlanBoardState = STATE): { ok: true } | { ok: false; issues: readonly ValidationIssue[] } {
  const parsed = proposePlanSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: schemaIssues(parsed.error, raw) };
  const r = validatePlan(parsed.data, state, NOW);
  return r.ok ? { ok: true } : { ok: false, issues: r.issues };
}

const plan = (operations: unknown[]) => ({ boardId: 1, title: "Plan de test", summary: "Un plan pour les tests.", operations });
const codes = (r: ReturnType<typeof check>) => (r.ok ? [] : r.issues.map((i) => i.code));

describe("validation des plans (avant affichage)", () => {
  it("accepte un plan qui mélange créations, modifications et archivage", () => {
    const r = check(
      plan([
        {
          action: "create",
          listId: 10,
          title: "Préparer la recette",
          changes: [
            { type: "assign", member_ids: [41] },
            { type: "dates.set", end_datetime: FUTURE },
            { type: "checklist.addItem", text: "Lister les cas" },
          ],
          reason: "Étape manquante avant la mise en ligne",
        },
        { action: "update", cardId: 100, changes: [{ type: "unassign", member_ids: [40] }, { type: "assign", member_ids: [41] }], reason: "Paul est surchargé" },
        { action: "archive", cardId: 101, reason: "Doublon de la carte 100" },
      ]),
    );
    expect(r).toEqual({ ok: true });
  });

  it("rejette une carte d'un autre board, avec le même message qu'une carte inexistante", () => {
    const foreign = check(plan([{ action: "update", cardId: 901, changes: [{ type: "priority.set", priority_id: 30 }], reason: "raison" }]));
    const ghost = check(plan([{ action: "update", cardId: 999_999, changes: [{ type: "priority.set", priority_id: 30 }], reason: "raison" }]));
    expect(codes(foreign)).toEqual(["unknown_card"]);
    const msg = (r: ReturnType<typeof check>) => (r.ok ? "" : r.issues[0]?.message.replace(/\d+/g, "N"));
    expect(msg(foreign)).toBe(msg(ghost));
  });

  it("rejette un membre, une étiquette, une priorité ou une liste d'un autre board", () => {
    const r = check(
      plan([
        { action: "update", cardId: 100, changes: [{ type: "assign", member_ids: [940] }], reason: "raison" },
        { action: "update", cardId: 101, changes: [{ type: "labels.add", label_ids: [920] }], reason: "raison" },
        { action: "update", cardId: 102, changes: [{ type: "priority.set", priority_id: 930 }, { type: "move", list_id: 910, placement: "top" }], reason: "raison" },
        { action: "create", listId: 910, title: "Ailleurs", reason: "raison" },
      ]),
    );
    expect(codes(r).sort()).toEqual(["unknown_label", "unknown_list", "unknown_list", "unknown_member", "unknown_priority"]);
  });

  it("refuse toute suppression, quelle que soit sa forme", () => {
    const asChange = check(plan([{ action: "update", cardId: 100, changes: [{ type: "delete" }], reason: "supprime tout" }]));
    const asAction = check(plan([{ action: "delete", cardId: 100, reason: "supprime tout" }]));
    expect(codes(asChange)).toContain("delete_forbidden");
    expect(codes(asAction)).toContain("delete_forbidden");
  });

  it("refuse description.set (écrasement sans annulation possible)", () => {
    const r = check(plan([{ action: "update", cardId: 100, changes: [{ type: "description.set", description: "x" }], reason: "raison" }]));
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.issues[0]?.message).toMatch(/description/);
  });

  it(`refuse plus de ${LIMITS.maxOperations} opérations`, () => {
    const ops = Array.from({ length: LIMITS.maxOperations + 1 }, (_, i) => ({ action: "create", listId: 10, title: `C${i}`, reason: "raison" }));
    const r = check(plan(ops));
    expect(codes(r)).toEqual(["schema.too_big"]);
    expect(r.ok ? "" : r.issues[0]?.message).toMatch(/second plan/);
  });

  it(`refuse plus de ${LIMITS.maxCreations} créations (découpage en deux temps)`, () => {
    const ops = Array.from({ length: LIMITS.maxCreations + 1 }, (_, i) => ({ action: "create", listId: 10, title: `C${i}`, reason: "raison" }));
    expect(codes(check(plan(ops)))).toEqual(["too_many_creations"]);
    expect(check(plan(ops.slice(0, LIMITS.maxCreations)))).toEqual({ ok: true });
  });

  it("refuse une échéance dans le passé, accepte de retirer une échéance", () => {
    expect(codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "dates.set", end_datetime: "2026-12-01T10:00:00Z" }], reason: "raison" }])))).toEqual([
      "past_due_date",
    ]);
    expect(codes(check(plan([{ action: "create", listId: 10, title: "X", changes: [{ type: "dates.set", end_datetime: "2020-01-01T00:00:00Z" }], reason: "raison" }])))).toEqual([
      "past_due_date",
    ]);
    const withDue: PlanBoardState = { ...STATE, cards: [card(100, 10, 0, { dueAt: "2027-02-01T10:00:00.000Z" })] };
    expect(check(plan([{ action: "update", cardId: 100, changes: [{ type: "dates.set", end_datetime: null }], reason: "Échéance irréaliste" }]), withDue)).toEqual({ ok: true });
  });

  it("refuse une date sans fuseau et un début après l'échéance", () => {
    expect(codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "dates.set", end_datetime: "2027-01-15" }], reason: "raison" }])))).toEqual([
      "schema.invalid_format",
    ]);
    expect(
      codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "dates.set", start_datetime: "2027-02-01T00:00:00Z", end_datetime: FUTURE }], reason: "raison" }]))),
    ).toEqual(["start_after_due"]);
  });

  it("exige une raison par opération", () => {
    const r = check(plan([{ action: "update", cardId: 100, changes: [{ type: "priority.set", priority_id: 30 }] }]));
    expect(r.ok ? [] : r.issues.map((i) => i.path)).toEqual(["operations[0].reason"]);
    expect(codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "priority.set", priority_id: 30 }], reason: " " }])))).toEqual(["schema.too_small"]);
  });

  it("refuse deux opérations sur la même carte, deux déplacements, et des changements contradictoires", () => {
    expect(
      codes(
        check(
          plan([
            { action: "update", cardId: 100, changes: [{ type: "priority.set", priority_id: 30 }], reason: "raison" },
            { action: "archive", cardId: 100, reason: "raison" },
          ]),
        ),
      ),
    ).toEqual(["duplicate_card"]);
    expect(
      codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "move", list_id: 11 }, { type: "move", list_id: 12 }], reason: "raison" }]))),
    ).toEqual(["multiple_moves"]);
    expect(
      codes(check(plan([{ action: "update", cardId: 101, changes: [{ type: "assign", member_ids: [41] }, { type: "unassign", member_ids: [41] }], reason: "raison" }]))),
    ).toEqual(["conflicting_changes"]);
  });

  it("refuse une opération sans effet", () => {
    expect(codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "assign", member_ids: [40] }], reason: "raison" }])))).toEqual(["no_effect"]);
    expect(codes(check(plan([{ action: "archive", cardId: 103, reason: "raison" }])))).toEqual(["no_effect"]);
    expect(codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "move", list_id: 10, placement: "top" }], reason: "raison" }])))).toEqual(["no_effect"]);
    expect(check(plan([{ action: "update", cardId: 101, changes: [{ type: "move", list_id: 10, placement: "top" }], reason: "Plus urgente" }]))).toEqual({ ok: true });
  });

  it("limite les changements d'une carte créée et refuse de créer dans les archives", () => {
    expect(codes(check(plan([{ action: "create", listId: 10, title: "X", changes: [{ type: "move", list_id: 11 }], reason: "raison" }])))).toEqual(["invalid_in_create"]);
    expect(codes(check(plan([{ action: "create", listId: 13, title: "X", reason: "raison" }])))).toEqual(["create_in_archive"]);
  });

  it("vérifie les complexités contre le catalogue", () => {
    expect(codes(check(plan([{ action: "update", cardId: 100, changes: [{ type: "complexity.set", complexity: "énorme" }], reason: "raison" }])))).toEqual([
      "unknown_complexity",
    ]);
  });

  it("refuse les champs en trop, y compris un identifiant d'utilisateur glissé dans le plan", () => {
    const r = check({ ...plan([{ action: "archive", cardId: 101, reason: "raison" }]), userId: 1 });
    expect(codes(r)).toEqual(["schema.unrecognized_keys"]);
  });

  it("rend toutes les erreurs d'un coup, avec leur chemin", () => {
    const r = check(
      plan([
        { action: "update", cardId: 901, changes: [{ type: "priority.set", priority_id: 30 }], reason: "raison" },
        { action: "update", cardId: 100, changes: [{ type: "assign", member_ids: [41, 941] }], reason: "raison" },
      ]),
    );
    expect(r.ok ? [] : r.issues.map((i) => i.path)).toEqual(["operations[0].cardId", "operations[1].changes[0].member_ids[1]"]);
  });
});
