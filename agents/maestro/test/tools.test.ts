/** Comportement des outils de lecture et de propose_plan, par le registre du socle, contre le faux Orqea. */
import { MAX_PROPOSAL_BODY_BYTES, parseProposal } from "@pod/proposals";
import { describe, expect, it } from "vitest";
import { callTool, forModel, inDays, NOW, planOf, seedTwoUsers } from "./support/harness.ts";

describe("list_board_cards", () => {
  it("résume les cartes sans description longue ni adresse", async () => {
    const seed = seedTwoUsers();
    const out = await forModel(seed.fake, seed.tokens.alice, "list_board_cards", { boardId: seed.boardA.board.id });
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
      ((await forModel(seed.fake, seed.tokens.alice, "list_board_cards", { boardId: a.board.id, ...filter })).tasks as { title: string }[]).map((t) => t.title);
    expect(await titles({ overdue: true })).toEqual(["Rédiger les textes"]);
    expect(await titles({ unassigned: true })).toEqual(["Rédiger les textes"]);
    expect(await titles({ memberId: seed.users.lea.id })).toEqual(["Choisir l'hébergeur", "Intégration HTML"]);
    expect(await titles({ listId: a.lists.doing.id })).toEqual(["Intégration HTML"]);
    expect(await titles({ status: "closed" })).toEqual(["Cahier des charges"]);
    expect(await titles({ status: "open", noDueDate: true })).toEqual(["Choisir l'hébergeur"]);
    expect(await titles({ dueWithinDays: 7 })).toEqual(["Maquettes page d'accueil"]);
    const p1 = await forModel(seed.fake, seed.tokens.alice, "list_board_cards", { boardId: a.board.id, limit: 2 });
    expect(p1).toMatchObject({ total: 5, returned: 2, nextCursor: "2" });
    const p3 = await forModel(seed.fake, seed.tokens.alice, "list_board_cards", { boardId: a.board.id, limit: 2, cursor: "4" });
    expect(p3).toMatchObject({ returned: 1, nextCursor: null });
  });

  it("rend le même résultat par la route du contrat et par le repli listes + cartes", async () => {
    const withRoute = seedTwoUsers();
    const without = seedTwoUsers({ tasksRoute: false });
    const a = await forModel(withRoute.fake, withRoute.tokens.alice, "list_board_cards", { boardId: withRoute.boardA.board.id });
    const b = await forModel(without.fake, without.tokens.alice, "list_board_cards", { boardId: without.boardA.board.id });
    expect(b).toEqual(a);
    expect(without.fake.requests.some((r) => r.path === "/api/mcp/cards")).toBe(true);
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
  it("rend UNE proposition du socle : POST /api/cards/plan, opération board.plan, corps chiffré ligne par ligne", async () => {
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
    expect(out).toMatchObject({ outcome: "ok", isError: false });
    const { proposal, body } = planOf(out);
    // Format du socle, revalidé tel quel : un seul appel, jamais DELETE, corps borné.
    expect(parseProposal(proposal)).toEqual(proposal);
    expect(proposal).toMatchObject({ agentId: "maestro", tool: "propose_plan", operation: "board.plan", call: { method: "POST", path: "/api/cards/plan" } });
    expect(Date.parse(proposal.expiresAt) - Date.parse(proposal.createdAt)).toBe(15 * 60_000);
    expect(proposal.createdAt).toBe(NOW.toISOString());
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(MAX_PROPOSAL_BODY_BYTES);

    expect(body).toMatchObject({ format: "maestro.plan", version: 1, board: { id: a.board.id }, selectedRows: [0, 1], execution: { route: "POST /api/cards/plan" } });
    expect(body.metrics.before.board).toEqual({ openCards: 4, overdue: 1, dueSoon: 1, unassigned: 1, noDueDate: 1 });
    expect(body.metrics.after.board).toEqual({ openCards: 4, overdue: 0, dueSoon: 2, unassigned: 0, noDueDate: 1 });
    expect(body.metrics.after.members[String(seed.users.lea.id)]).toMatchObject({ openCards: 3, dueSoon: 1 });
    // Deltas creux : seuls les compteurs qui bougent.
    expect(body.rows.map((r) => r.metricsDelta.board?.overdue ?? 0)).toEqual([0, -1]);
    expect(body.rows[1]!.metricsDelta.board).toEqual({ overdue: -1, dueSoon: 1, unassigned: -1 });
    expect(body.rows.map((r) => [r.cardTitle, r.reason])).toEqual([
      ["Maquettes page d'accueil", "Alice a deux cartes ouvertes"],
      ["Rédiger les textes", "En retard depuis 2 jours"],
    ]);
    expect(body.names.members[String(seed.users.lea.id)]).toBe("Léa");
    // Libellés : seulement ce que le plan cite (la liste « En cours » n'y est pas).
    expect(Object.values(body.names.lists)).toEqual(["À faire"]);
    // Le corps ne porte pas l'état avant des cartes (il ne sert qu'à calculer l'annulation).
    expect(JSON.stringify(body)).not.toContain("Description longue confidentielle");
    expect(body).not.toHaveProperty("context");

    // Le modèle reçoit le résumé chiffré de la carte de confirmation, ni étapes ni annulation.
    const fm = JSON.parse(out.content) as { proposed: boolean; summary: string };
    expect(fm.proposed).toBe(true);
    expect(fm.summary).toBe(proposal.summary);
    expect(fm.summary).toMatch(/^Plan « Équilibrer Alice et Léa » \(board « Site v2 »\) : 2 opération\(s\)/);
    expect(fm.summary).toMatch(/en retard 1 → 0/);
    expect(fm.summary).toMatch(/Léa 2 → 3/);
    expect(fm.summary.length).toBeLessThanOrEqual(500);
    expect(out.content).not.toContain("/api/cards/bulk");
  });

  it("résume en anglais pour une interface en anglais", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const out = await callTool(
      seed.fake,
      seed.tokens.alice,
      "propose_plan",
      { boardId: a.board.id, title: "Tidy up", summary: "Archive an old card.", operations: [{ action: "archive", cardId: a.cards[4]!.id, reason: "Done long ago" }] },
      { locale: "en" },
    );
    expect(planOf(out).proposal.summary).toMatch(/^Plan "Tidy up" \(board "Site v2"\): 1 operation\(s\) — 0 creation\(s\), 0 update\(s\), 1 archive\(s\)\./);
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
    expect(out.outcome).toBe("ok");
    expect(planOf(out).body.metrics.partial).toBe(true);
    expect(seed.fake.requests.some((r) => r.path === `/api/mcp/tasks/${late.id}`)).toBe(true);
  });

  it("refuse un plan trop volumineux pour une proposition et demande de le découper en deux temps", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const long = "Raison détaillée ".repeat(16).trim().slice(0, 270);
    const operations = Array.from({ length: 20 }, (_, i) => ({
      action: "create",
      listId: a.lists.todo.id,
      title: `Étape ${i + 1} du lancement, avec un titre assez long pour peser dans le corps`,
      description: "Description de la carte ".repeat(40),
      changes: [{ type: "checklist.addItem", text: "Préparer" }, { type: "checklist.addItem", text: "Vérifier" }],
      reason: long,
    }));
    const out = await callTool(seed.fake, seed.tokens.alice, "propose_plan", { boardId: a.board.id, title: "Grand découpage", summary: "Vingt cartes très détaillées.", operations });
    expect(out).toMatchObject({ outcome: "invalid_input", isError: true });
    expect(out.proposal).toBeUndefined();
    const fm = JSON.parse(out.content) as { error: string; message: string };
    expect(fm.error).toBe("plan_too_large");
    expect(fm.message).toMatch(/au plus 20000/);
    expect(fm.message).toMatch(/deux temps/);
    const fit = Number(/environ (\d+) opérations/.exec(fm.message)?.[1]);
    expect(fit).toBeGreaterThanOrEqual(1);
    expect(fit).toBeLessThan(20);
    expect(seed.fake.writes()).toEqual([]);
  });
});
