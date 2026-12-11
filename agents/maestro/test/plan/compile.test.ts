import { describe, expect, it } from "vitest";
import { LIMITS } from "../../../../packages/tools/src/maestro/limits.ts";
import { ARCHIVE_LIST_REF, assertBulkLimits, compilePlan } from "../../../../packages/tools/src/maestro/plan/compile.ts";
import type { BulkBody, Change, CompiledStep, PlanRow } from "../../../../packages/tools/src/maestro/plan/types.ts";

const CTX = { boardId: 1, archiveList: { id: 13 }, archiveListTitle: "Archives" } as const;

const update = (index: number, cardId: number, changes: Change[]): PlanRow => ({ index, action: "update", cardId, changes, reason: "raison" });
const bulkBodies = (steps: readonly CompiledStep[]): BulkBody[] => steps.flatMap((s) => (s.kind === "bulk" ? [s.request.body] : []));

describe("compilateur de plans", () => {
  it("ordonne : liste d'archives, créations, attributs groupés, puis déplacements", () => {
    const rows: PlanRow[] = [
      update(0, 100, [{ type: "move", list_id: 11, placement: "bottom" }, { type: "priority.set", priority_id: 30 }]),
      { index: 1, action: "create", ref: "new-1", listId: 10, title: "Nouvelle", changes: [{ type: "assign", member_ids: [41] }], reason: "raison" },
      { index: 2, action: "archive", cardId: 101, reason: "raison" },
    ];
    const steps = compilePlan(rows, { ...CTX, archiveList: null });
    expect(steps.map((s) => s.kind)).toEqual(["create_list", "create_card", "bulk", "bulk", "bulk", "bulk"]);
    expect(steps[0]).toMatchObject({ kind: "create_list", ref: ARCHIVE_LIST_REF, request: { method: "POST", path: "/api/lists", body: { title: "Archives", board_id: 1 } } });
    const bodies = bulkBodies(steps);
    // Attributs d'abord (carte 100, puis carte créée), déplacements ensuite (100 vers 11, 101 vers les archives créées).
    expect(bodies[0]).toEqual({ card_ids: [100], operations: [{ type: "priority.set", priority_id: 30 }] });
    expect(bodies[1]).toEqual({ card_ids: [{ ref: "new-1" }], operations: [{ type: "assign", user_ids: [41] }] });
    expect(bodies[2]).toEqual({ card_ids: [100], operations: [{ type: "move", list_id: 11, placement: "bottom" }] });
    expect(bodies[3]).toEqual({ card_ids: [101], operations: [{ type: "move", list_id: { ref: ARCHIVE_LIST_REF }, placement: "top" }] });
  });

  it("ne crée pas de liste d'archives si elle existe ou si rien n'est archivé", () => {
    expect(compilePlan([{ index: 0, action: "archive", cardId: 101, reason: "raison" }], CTX).map((s) => s.kind)).toEqual(["bulk"]);
    expect(compilePlan([update(0, 100, [{ type: "priority.set", priority_id: 30 }])], { ...CTX, archiveList: null }).map((s) => s.kind)).toEqual(["bulk"]);
  });

  it("regroupe les cartes qui reçoivent exactement la même liste d'opérations", () => {
    const steps = compilePlan(
      [
        update(0, 100, [{ type: "labels.add", label_ids: [20] }, { type: "priority.set", priority_id: 30 }]),
        update(1, 101, [{ type: "priority.set", priority_id: 30 }, { type: "labels.add", label_ids: [20] }]),
        update(2, 102, [{ type: "labels.add", label_ids: [20] }, { type: "priority.set", priority_id: 30 }]),
      ],
      CTX,
    );
    expect(bulkBodies(steps)).toEqual([
      { card_ids: [100, 102], operations: [{ type: "labels.add", label_ids: [20] }, { type: "priority.set", priority_id: 30 }] },
      { card_ids: [101], operations: [{ type: "priority.set", priority_id: 30 }, { type: "labels.add", label_ids: [20] }] },
    ]);
    expect(steps[0]?.rows).toEqual([0, 2]);
  });

  it("met les dates d'une carte créée dans sa création et traduit member_ids en user_ids", () => {
    const steps = compilePlan(
      [
        {
          index: 0,
          action: "create",
          ref: "new-1",
          listId: 10,
          title: "Recette",
          description: "Cas à tester",
          changes: [
            { type: "dates.set", start_datetime: "2027-01-10T08:00:00.000Z", end_datetime: "2027-01-15T16:00:00.000Z" },
            { type: "assign", member_ids: [40, 41] },
            { type: "checklist.addItem", text: "Mobile" },
          ],
          reason: "raison",
        },
      ],
      CTX,
    );
    expect(steps[0]).toEqual({
      kind: "create_card",
      ref: "new-1",
      rows: [0],
      request: {
        method: "POST",
        path: "/api/cards",
        body: { title: "Recette", list_id: 10, description: "Cas à tester", start_datetime: "2027-01-10T08:00:00.000Z", end_datetime: "2027-01-15T16:00:00.000Z" },
      },
    });
    expect(bulkBodies(steps)).toEqual([
      { card_ids: [{ ref: "new-1" }], operations: [{ type: "assign", user_ids: [40, 41] }, { type: "checklist.addItem", text: "Mobile" }] },
    ]);
  });

  it(`découpe en appels de ${LIMITS.bulkMaxCards} cartes au plus`, () => {
    const rows = Array.from({ length: 450 }, (_, i) => update(i, 1000 + i, [{ type: "priority.set", priority_id: 30 }]));
    const bodies = bulkBodies(compilePlan(rows, CTX));
    expect(bodies.map((b) => b.card_ids.length)).toEqual([200, 200, 50]);
    expect(bodies.flatMap((b) => b.card_ids)).toEqual(rows.map((r) => (r.action === "update" ? r.cardId : 0)));
  });

  it(`tient ${LIMITS.bulkMaxOperations} opérations par appel : le déplacement part à part`, () => {
    const items: Change[] = Array.from({ length: 20 }, (_, i) => ({ type: "checklist.addItem", text: `Élément ${i}` }));
    const steps = compilePlan([update(0, 100, [...items, { type: "move", list_id: 11, placement: "top" }])], CTX);
    expect(bulkBodies(steps).map((b) => b.operations.length)).toEqual([20, 1]);
    expect(() => compilePlan([update(0, 100, [...items, { type: "checklist.addItem", text: "21e" }])], CTX)).toThrow(/au plus 20/);
  });

  it("garde l'ordre du plan dans une liste : en tête, la première ligne finit au-dessus", () => {
    const top = bulkBodies(
      compilePlan(
        [update(0, 100, [{ type: "move", list_id: 11, placement: "top" }]), update(1, 101, [{ type: "move", list_id: 11, placement: "top" }]), update(2, 102, [{ type: "move", list_id: 11, placement: "top" }])],
        CTX,
      ),
    );
    // Orqea traite card_ids dans l'ordre : 102, 101 puis 100 placé en tête ⇒ 100, 101, 102.
    expect(top).toEqual([{ card_ids: [102, 101, 100], operations: [{ type: "move", list_id: 11, placement: "top" }] }]);
    const bottom = bulkBodies(compilePlan([update(0, 100, [{ type: "move", list_id: 11, placement: "bottom" }]), update(1, 101, [{ type: "move", list_id: 11, placement: "bottom" }])], CTX));
    expect(bottom).toEqual([{ card_ids: [100, 101], operations: [{ type: "move", list_id: 11, placement: "bottom" }] }]);
  });

  it("ne produit jamais de delete ni d'appel hors bornes", () => {
    const bad: CompiledStep = { kind: "bulk", rows: [0], cardRows: [0], request: { method: "POST", path: "/api/cards/bulk", body: { card_ids: [1], operations: [{ type: "delete" } as never] } } };
    expect(() => assertBulkLimits([bad])).toThrow(/delete/);
    const empty: CompiledStep = { kind: "bulk", rows: [0], cardRows: [], request: { method: "POST", path: "/api/cards/bulk", body: { card_ids: [], operations: [{ type: "priority.set", priority_id: null }] } } };
    expect(() => assertBulkLimits([empty])).toThrow();
  });
});
