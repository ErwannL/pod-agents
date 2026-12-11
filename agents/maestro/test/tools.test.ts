/** Comportement des outils de lecture et de propose_plan contre le faux Orqea. */
import { describe, expect, it } from "vitest";
import type { PlanProposal } from "../../../packages/tools/src/maestro/index.ts";
import { callTool, forModel, inDays, NOW, seedTwoUsers } from "./support/harness.ts";

describe("list_board_tasks", () => {
  it("résume les cartes sans description longue ni adresse", async () => {
    const seed = seedTwoUsers();
    const out = await forModel(seed.fake, seed.tokens.alice, "list_board_tasks", { boardId: seed.boardA.board.id });
    expect(out).toMatchObject({ ok: true, now: NOW.toISOString(), total: 5, returned: 5, nextCursor: null, truncated: false });
    const text = JSON.stringify(out);
    expect(text).not.toContain("Description longue confidentielle");
    expect(text).not.toContain("@exemple.test");
    const tasks = out.tasks as { id: number; title: string; list: { title: string }; overdue: boolean; closed: boolean; assigneeIds: number[] }[];
    expect(tasks.map((t) => t.title)).toEqual(["Maquettes page d'accueil", "Rédiger les textes", "Choisir l'hébergeur", "Intégration HTML", "Cahier des charges"]);
    expect(tasks[1]).toMatchObject({ overdue: true, closed: false, list: { title: "À faire" } });
    expect(tasks[4]).toMatchObject({ closed: true, overdue: false });
  });

  it("filtre (en retard, sans responsable, membre, liste, statut) et pagine", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const titles = async (filter: object) =>
      ((await forModel(seed.fake, seed.tokens.alice, "list_board_tasks", { boardId: a.board.id, ...filter })).tasks as { title: string }[]).map((t) => t.title);
    expect(await titles({ overdue: true })).toEqual(["Rédiger les textes"]);
    expect(await titles({ unassigned: true })).toEqual(["Rédiger les textes"]);
    expect(await titles({ memberId: seed.users.lea.id })).toEqual(["Choisir l'hébergeur", "Intégration HTML"]);
    expect(await titles({ listId: a.lists.doing.id })).toEqual(["Intégration HTML"]);
    expect(await titles({ status: "closed" })).toEqual(["Cahier des charges"]);
    expect(await titles({ status: "open", noDueDate: true })).toEqual(["Choisir l'hébergeur"]);
    expect(await titles({ dueWithinDays: 7 })).toEqual(["Maquettes page d'accueil"]);
    const p1 = await forModel(seed.fake, seed.tokens.alice, "list_board_tasks", { boardId: a.board.id, limit: 2 });
    expect(p1).toMatchObject({ total: 5, returned: 2, nextCursor: "2" });
    const p3 = await forModel(seed.fake, seed.tokens.alice, "list_board_tasks", { boardId: a.board.id, limit: 2, cursor: "4" });
    expect(p3).toMatchObject({ returned: 1, nextCursor: null });
  });

  it("rend le même résultat par la route du contrat et par le repli listes + cartes", async () => {
    const withRoute = seedTwoUsers();
    const without = seedTwoUsers({ tasksRoute: false });
    const a = await forModel(withRoute.fake, withRoute.tokens.alice, "list_board_tasks", { boardId: withRoute.boardA.board.id });
    const b = await forModel(without.fake, without.tokens.alice, "list_board_tasks", { boardId: without.boardA.board.id });
    expect(b).toEqual(a);
    expect(without.fake.requests.some((r) => r.path === "/api/cards")).toBe(true);
  });
});

describe("list_members", () => {
  it("rend l'id et le nom, jamais l'adresse, même quand le nom d'utilisateur est une adresse", async () => {
    const seed = seedTwoUsers();
    const odd = seed.fake.addUser("paul.durand@exemple.test");
    seed.boardA.board.memberIds.push(odd.id);
    const out = await forModel(seed.fake, seed.tokens.alice, "list_members", { boardId: seed.boardA.board.id });
    expect(out.members).toEqual([
      { id: seed.users.alice.id, name: "Alice" },
      { id: seed.users.lea.id, name: "Léa" },
      { id: odd.id, name: `Membre n°${odd.id}` },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/@/);
  });
});

describe("get_workload", () => {
  it("rend des agrégats par membre et jette tout détail que la route laisserait passer", async () => {
    const seed = seedTwoUsers({ workloadLeaksDetail: true });
    const out = await forModel(seed.fake, seed.tokens.alice, "get_workload", { boardId: seed.boardA.board.id });
    expect(out).toMatchObject({ ok: true, source: "orqea", horizonDays: 7, chronoPeriodDays: 30, unassigned: { openCards: 1, overdue: 1, dueSoon: 0 } });
    expect(out.members).toEqual([
      { id: seed.users.alice.id, name: "Alice", openCards: 2, dueSoon: 1, overdue: 0, trackedMinutes: 0 },
      { id: seed.users.lea.id, name: "Léa", openCards: 2, dueSoon: 0, overdue: 0, trackedMinutes: 120 },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/entries|card_id|seconds/);
  });

  it("se replie sur une estimation sans Chrono si la route de charge n'existe pas", async () => {
    const seed = seedTwoUsers({ workloadRoute: false });
    const out = await forModel(seed.fake, seed.tokens.alice, "get_workload", { boardId: seed.boardA.board.id });
    expect(out).toMatchObject({ ok: true, source: "estimation", chronoPeriodDays: null, unassigned: { openCards: 1, overdue: 1 } });
    const members = out.members as { id: number; openCards: number; trackedMinutes: null }[];
    expect(members.find((m) => m.id === seed.users.alice.id)).toMatchObject({ openCards: 2, trackedMinutes: null });
    expect(out.note).toMatch(/Chrono/);
  });
});

describe("propose_plan", () => {
  it("chiffre la charge et les retards avant/après, ligne par ligne", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const out = await callTool(seed.fake, seed.tokens.alice, "propose_plan", {
      boardId: a.board.id,
      title: "Équilibrer Alice et Léa",
      summary: "Alice passe une carte à Léa ; la carte en retard reçoit une échéance réaliste.",
      operations: [
        { action: "update", cardId: a.cards[0]!.id, changes: [{ type: "unassign", member_ids: [seed.users.alice.id] }, { type: "assign", member_ids: [seed.users.lea.id] }], reason: "Alice a deux cartes ouvertes" },
        { action: "update", cardId: a.cards[1]!.id, changes: [{ type: "dates.set", end_datetime: inDays(6) }, { type: "assign", member_ids: [seed.users.alice.id] }], reason: "En retard depuis 2 jours" },
      ],
    });
    expect(out.kind).toBe("proposal");
    const p = (out as { proposal: PlanProposal }).proposal;
    expect(p.metrics.before.board).toEqual({ openCards: 4, overdue: 1, dueSoon: 1, unassigned: 1, noDueDate: 1 });
    expect(p.metrics.after.board).toEqual({ openCards: 4, overdue: 0, dueSoon: 2, unassigned: 0, noDueDate: 1 });
    expect(p.metrics.after.members[String(seed.users.lea.id)]).toMatchObject({ openCards: 3, dueSoon: 1 });
    expect(p.rows.map((r) => r.metricsDelta.board.overdue)).toEqual([0, -1]);
    expect(p.names.members[String(seed.users.lea.id)]).toBe("Léa");
    expect(p.headers).toEqual({ "X-Orqea-Agent": "maestro", "X-Orqea-Agent-Proposal": p.id });
    expect(Date.parse(p.expiresAt) - Date.parse(p.createdAt)).toBe(15 * 60_000);
    expect(p.context.before[String(a.cards[0]!.id)]).toMatchObject({ title: "Maquettes page d'accueil" });
    const fm = out.forModel as { status: string; metrics: { board: { before: { overdue: number }; after: { overdue: number } } } };
    expect(fm.status).toBe("proposed");
    expect(fm.metrics.board.before.overdue).toBe(1);
    expect(fm.metrics.board.after.overdue).toBe(0);
    // Le modèle ne reçoit ni les étapes ni le plan d'annulation : seulement un résumé.
    expect(JSON.stringify(fm)).not.toContain("/api/cards/bulk");
  });

  it("valide les cartes citées au-delà des 1000 premières en les lisant une à une", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    for (let i = 0; i < 1000; i++) seed.fake.addCard(a.lists.done.id, `Ancienne ${i}`);
    const late = seed.fake.addCard(a.lists.done.id, "La 1006e carte");
    const out = await callTool(seed.fake, seed.tokens.alice, "propose_plan", {
      boardId: a.board.id,
      title: "Ménage",
      summary: "Archive une très vieille carte.",
      operations: [{ action: "archive", cardId: late.id, reason: "Terminée depuis longtemps" }],
    });
    expect(out.kind).toBe("proposal");
    expect((out as { proposal: PlanProposal }).proposal.metrics.partial).toBe(true);
    expect(seed.fake.requests.some((r) => r.path === `/api/cards/${late.id}`)).toBe(true);
  });
});
