/**
 * Annulation : un faux exécuteur (le rôle du front, comportement par défaut tant que
 * `POST /api/cards/plan` n'existe pas) rejoue une à une les étapes du corps de la proposition sur un
 * board en mémoire, puis son plan d'annulation. Le board doit redevenir identique, hors cartes
 * créées (archivées) et liste d'archives créée.
 */
import type { Proposal } from "@pod/proposals";
import { maestro } from "@pod/tools";
import { describe, expect, it } from "vitest";
import type { FakeCard, FakeOrqea } from "./support/fake-orqea.ts";
import { executeSteps } from "./support/front-executor.ts";
import { callTool, inDays, planOf, seedTwoUsers } from "./support/harness.ts";

type Seed = ReturnType<typeof seedTwoUsers>;

/** Ce qui doit être rétabli, les ensembles triés (l'ordre des responsables n'est pas un état visible). */
function visible(c: FakeCard) {
  return { ...c, memberIds: [...c.memberIds].sort(), labelIds: [...c.labelIds].sort() };
}

function originalState(fake: FakeOrqea, boardId: number, originalIds: ReadonlySet<number>) {
  const { lists, cards } = fake.dump(boardId);
  return { lists, cards: cards.filter((c) => originalIds.has(c.id)).map(visible) };
}

async function propose(seed: Seed, operations: unknown[]): Promise<maestro.PlanBody & { proposal: Proposal; headers: Record<string, string> }> {
  const out = await callTool(seed.fake, seed.tokens.alice, "propose_plan", {
    boardId: seed.boardA.board.id,
    title: "Réorganisation",
    summary: "Plan de test de l'annulation.",
    operations,
  });
  const { proposal, body } = planOf(out);
  // SEC-15 : en-têtes que le front joint à chaque requête, tirés de l'enveloppe de la proposition.
  const headers = { [maestro.MAESTRO_AGENT_HEADER]: proposal.agentId, [maestro.MAESTRO_PROPOSAL_HEADER]: proposal.id };
  return { ...body, proposal, headers };
}

function mixedPlan(seed: Seed) {
  const { lists, labels, priorities, cards } = seed.boardA;
  const { alice, lea } = seed.users;
  return [
    {
      action: "create",
      listId: lists.todo.id,
      title: "Préparer la recette",
      changes: [
        { type: "assign", member_ids: [lea.id] },
        { type: "labels.add", label_ids: [labels.urgent.id] },
        { type: "priority.set", priority_id: priorities.high.id },
        { type: "complexity.set", complexity: "light" },
        { type: "dates.set", end_datetime: inDays(20) },
        { type: "checklist.addItem", text: "Lister les parcours" },
        { type: "checklist.addItem", text: "Tester sur mobile" },
      ],
      reason: "Étape manquante avant la mise en ligne",
    },
    { action: "create", listId: lists.doing.id, title: "Mettre en ligne", reason: "Dernière étape du lancement" },
    {
      action: "update",
      cardId: cards[0]!.id,
      changes: [
        { type: "move", list_id: lists.doing.id, placement: "top" },
        { type: "unassign", member_ids: [alice.id] },
        { type: "assign", member_ids: [lea.id] },
        { type: "dates.set", end_datetime: inDays(5) },
        { type: "title.prefix", text: "[V2] " },
      ],
      reason: "Alice est surchargée ; Léa est disponible",
    },
    {
      action: "update",
      cardId: cards[1]!.id,
      changes: [
        { type: "dates.set", end_datetime: inDays(4) },
        { type: "priority.set", priority_id: priorities.high.id },
        { type: "labels.set", label_ids: [labels.shipped.id] },
      ],
      reason: "En retard : nouvelle échéance réaliste",
    },
    { action: "update", cardId: cards[2]!.id, changes: [{ type: "move", list_id: lists.todo.id, placement: "top" }, { type: "complexity.set", complexity: "high" }], reason: "Bloque le reste" },
    {
      action: "update",
      cardId: cards[3]!.id,
      changes: [{ type: "labels.add", label_ids: [labels.urgent.id] }, { type: "dates.set", start_datetime: inDays(1), reminder_minutes: 60 }],
      reason: "Démarre demain",
    },
    { action: "archive", cardId: cards[4]!.id, reason: "Terminée depuis longtemps" },
  ];
}

describe("annulation d'un plan appliqué", () => {
  it("rend le board identique, hors cartes créées (archivées) et liste d'archives créée", async () => {
    const seed = seedTwoUsers();
    const { fake, boardA } = seed;
    const ids = new Set(boardA.cards.map((c) => c.id));
    const before = originalState(fake, boardA.board.id, ids);

    const proposal = await propose(seed, mixedPlan(seed));
    const run = await executeSteps(proposal.steps, { fetch: fake.fetch, token: seed.tokens.alice, headers: proposal.headers });
    expect(run.failedAt).toBeNull();

    // L'aller a bien eu lieu.
    const c0 = fake.cards.get(boardA.cards[0]!.id)!;
    expect(c0).toMatchObject({ listId: boardA.lists.doing.id, position: 0, title: "[V2] Maquettes page d'accueil", memberIds: [seed.users.lea.id] });
    expect(fake.cards.get(boardA.cards[2]!.id)!.position).toBe(0);
    const archive = fake.listsOf(boardA.board.id).find((l) => /^archiv/i.test(l.title))!;
    expect(fake.cards.get(boardA.cards[4]!.id)!.listId).toBe(archive.id);
    const created = [...fake.cards.values()].filter((c) => !ids.has(c.id) && fake.boardOfCard(c).id === boardA.board.id);
    expect(created.map((c) => c.title).sort()).toEqual(["Mettre en ligne", "Préparer la recette"]);
    expect(created.find((c) => c.title === "Préparer la recette")).toMatchObject({ memberIds: [seed.users.lea.id], complexity: "light", checklist: [{ title: "Lister les parcours" }, { title: "Tester sur mobile" }] });
    expect(originalState(fake, boardA.board.id, ids)).not.toEqual(before);

    // Annulation, avec les références de l'aller.
    const back = await executeSteps(proposal.undo.steps, { fetch: fake.fetch, token: seed.tokens.alice, headers: proposal.headers, refs: run.refs, skipUnresolved: true });
    expect(back.failedAt).toBeNull();
    const after = originalState(fake, boardA.board.id, ids);
    expect(after.cards).toEqual(before.cards);
    // Seule différence de structure : la liste d'archives créée par le plan, où sont les cartes créées.
    expect(after.lists.filter((l) => l.id !== archive.id)).toEqual(before.lists);
    for (const c of created) expect(fake.cards.get(c.id)!.listId).toBe(archive.id);
    expect(proposal.undo.irreversible.map((p) => p.what).sort()).toEqual(["archive_list_created", "created_card_archived", "created_card_archived"]);
  });

  it("trace chaque écriture du front avec l'agent et la proposition (SEC-15)", async () => {
    const seed = seedTwoUsers();
    const proposal = await propose(seed, mixedPlan(seed));
    await executeSteps(proposal.steps, { fetch: seed.fake.fetch, token: seed.tokens.alice, headers: proposal.headers });
    const writes = seed.fake.writes();
    expect(writes.length).toBe(proposal.steps.length);
    for (const w of writes) {
      expect(w.agentHeader).toBe("maestro");
      expect(w.proposalHeader).toBe(proposal.proposal.id);
    }
  });

  it("signale les éléments de checklist ajoutés, seule trace qui reste après annulation", async () => {
    const seed = seedTwoUsers();
    const { fake, boardA } = seed;
    const ids = new Set(boardA.cards.map((c) => c.id));
    const before = originalState(fake, boardA.board.id, ids);
    const proposal = await propose(seed, [
      { action: "update", cardId: boardA.cards[0]!.id, changes: [{ type: "checklist.addItem", text: "Valider avec le client" }, { type: "priority.set", priority_id: boardA.priorities.high.id }], reason: "Validation manquante" },
    ]);
    expect(proposal.rows[0]?.reversible).toBe(false);
    expect(proposal.undo.irreversible.map((p) => [p.row, p.what])).toEqual([[0, "checklist_items"]]);
    expect(proposal.undo.irreversible[0]?.detail).toContain("1 élément");
    const run = await executeSteps(proposal.steps, { fetch: fake.fetch, token: seed.tokens.alice });
    await executeSteps(proposal.undo.steps, { fetch: fake.fetch, token: seed.tokens.alice, refs: run.refs, skipUnresolved: true });
    const after = originalState(fake, boardA.board.id, ids);
    const strip = (s: typeof before) => s.cards.map((c) => ({ ...c, checklist: [] }));
    expect(strip(after)).toEqual(strip(before));
    expect(fake.cards.get(boardA.cards[0]!.id)!.checklist).toEqual([{ title: "Valider avec le client", done: false }]);
  });

  it("après un aller interrompu par une panne, l'annulation proposée aussitôt rétablit le board", async () => {
    const seed = seedTwoUsers();
    const { fake, boardA } = seed;
    const ids = new Set(boardA.cards.map((c) => c.id));
    const before = originalState(fake, boardA.board.id, ids);
    const proposal = await propose(seed, mixedPlan(seed));
    const bulkIndexes = proposal.steps.flatMap((s, i) => (s.kind === "bulk" ? [i] : []));
    let bulkSeen = 0;
    fake.failWhen = (r) => r.path === "/api/cards/bulk" && ++bulkSeen === 3;
    const run = await executeSteps(proposal.steps, { fetch: fake.fetch, token: seed.tokens.alice });
    expect(run.failedAt).toBe(bulkIndexes[2]);
    fake.failWhen = null;

    const back = await executeSteps(proposal.undo.steps, { fetch: fake.fetch, token: seed.tokens.alice, refs: run.refs, skipUnresolved: true });
    expect(back.failedAt).toBeNull();
    expect(originalState(fake, boardA.board.id, ids).cards).toEqual(before.cards);
  });

  it("une sélection partielle (cases décochées) est un simple filtre des étapes, et s'annule aussi", async () => {
    const seed = seedTwoUsers();
    const { fake, boardA } = seed;
    const ids = new Set(boardA.cards.map((c) => c.id));
    const before = originalState(fake, boardA.board.id, ids);
    const proposal = await propose(seed, mixedPlan(seed));
    const selection = maestro.selectRows(proposal, [1, 2, 4]); // une création, deux modifications ; ni archivage ni recette
    expect(selection.steps.some((s) => s.kind === "create_list")).toBe(false);
    expect(selection.steps.filter((s) => s.kind === "create_card")).toHaveLength(1);
    for (const s of selection.steps) if (s.kind === "bulk") expect(s.cardRows.every((r) => [1, 2, 4].includes(r))).toBe(true);
    // Chiffres de la sélection : avant + deltas des lignes cochées.
    expect(selection.metricsAfter).toEqual(maestro.addDeltas(proposal.metrics.before, proposal.rows.filter((r) => [1, 2, 4].includes(r.index)).map((r) => r.metricsDelta)));

    const run = await executeSteps(selection.steps, { fetch: fake.fetch, token: seed.tokens.alice });
    expect(run.failedAt).toBeNull();
    expect(fake.cards.get(boardA.cards[4]!.id)!.listId).toBe(boardA.lists.done.id);
    expect(fake.cards.get(boardA.cards[1]!.id)!.priorityId).toBeNull();
    expect(fake.listsOf(boardA.board.id).some((l) => /^archiv/i.test(l.title))).toBe(false);

    const back = await executeSteps(selection.undo.steps, { fetch: fake.fetch, token: seed.tokens.alice, refs: run.refs, skipUnresolved: true });
    expect(back.failedAt).toBeNull();
    expect(originalState(fake, boardA.board.id, ids).cards).toEqual(before.cards);
    // L'aller n'a pas créé la liste d'archives : l'annulation la crée pour y ranger la carte créée.
    const archive = fake.listsOf(boardA.board.id).find((l) => /^archiv/i.test(l.title));
    expect(archive).toBeDefined();
    expect(fake.cards.get(run.refs["new-2"]!)!.listId).toBe(archive!.id);
  });

  it("toutes les cases cochées : la sélection rend exactement les étapes du corps", async () => {
    const seed = seedTwoUsers();
    const proposal = await propose(seed, mixedPlan(seed));
    const all = maestro.selectRows(proposal, proposal.selectedRows);
    expect(all.steps).toEqual(proposal.steps);
    expect(all.undo).toEqual(proposal.undo);
    expect(all.metricsAfter).toEqual(proposal.metrics.after);
    // L'annulation déclare la liste d'archives sous la même référence que l'aller : jamais deux listes.
    expect(proposal.undo.steps.filter((s) => s.kind === "create_list").map((s) => (s.kind === "create_list" ? s.ref : ""))).toEqual(["archive-list"]);
    expect(proposal.steps.filter((s) => s.kind === "create_list").map((s) => (s.kind === "create_list" ? s.ref : ""))).toEqual(["archive-list"]);
  });
});
