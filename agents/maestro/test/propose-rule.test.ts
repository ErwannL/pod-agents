/** propose_rule : catalogue, propriétaire, destinataires par id, garde-fous #407. */
import { parseProposal } from "@pod/proposals";
import { describe, expect, it } from "vitest";
import { fires } from "../../../packages/tools/src/maestro/rules/validate.ts";
import { callTool, forModel, issueCodes, seedTwoUsers } from "./support/harness.ts";

type Seed = ReturnType<typeof seedTwoUsers>;

const rule = (seed: Seed, extra: Record<string, unknown> = {}) => ({
  boardId: seed.boardA.board.id,
  name: "Livré en Fait",
  trigger: { type: "card_moved", list_id: seed.boardA.lists.done.id },
  actions: [{ type: "labels.add", label_ids: [seed.boardA.labels.shipped.id] }],
  explanation: "Chaque carte arrivée en Fait est étiquetée Livré.",
  ...extra,
});

describe("propose_rule", () => {
  it("rend une proposition du socle : la requête exacte de création, membres traduits en user_id", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const out = await callTool(seed.fake, seed.tokens.alice, "propose_rule", {
      ...rule(seed),
      name: "Prévenir Léa des urgences en retard",
      trigger: { type: "daily_check" },
      conditions: [
        [{ type: "is_overdue" }, { type: "has_label", label_id: a.labels.urgent.id }],
        [{ type: "assigned_to", member_id: seed.users.lea.id }, { type: "has_priority", negate: true }],
      ],
      actions: [
        { type: "notify_email", member_ids: [seed.users.lea.id], subject: "Carte en retard", template: "{{card.title}} est en retard ({{card.due}})." },
        { type: "assign", member_ids: [seed.users.alice.id] },
      ],
    });
    expect(out.outcome, out.content).toBe("ok");
    const p = parseProposal(out.proposal);
    expect(p).toMatchObject({ version: 1, agentId: "maestro", tool: "propose_rule", operation: "rule.create" });
    expect(p.summary).toMatch(/^Règle « Prévenir Léa des urgences en retard » pour le board « Site v2 » \(ouverte pré-remplie dans la fenêtre des règles\)/);
    expect(JSON.parse(out.content)).toEqual({ proposed: true, summary: p.summary, note: "En attente de confirmation par l'utilisateur." });
    expect(p.call).toEqual({
      method: "POST",
      path: `/api/boards/${a.board.id}/rules`,
      body: {
        name: "Prévenir Léa des urgences en retard",
        trigger: { type: "daily_check" },
        conditions: [
          [{ type: "is_overdue" }, { type: "has_label", label_id: a.labels.urgent.id }],
          [{ type: "assigned_to", user_id: seed.users.lea.id }, { type: "has_priority", negate: true }],
        ],
        actions: [
          { type: "notify_email", user_ids: [seed.users.lea.id], subject: "Carte en retard", template: "{{card.title}} est en retard ({{card.due}})." },
          { type: "assign", user_ids: [seed.users.alice.id] },
        ],
        enabled: true,
      },
    });
    expect(seed.fake.writes()).toEqual([]);
  });

  it("n'est pas proposée si l'utilisateur n'est pas propriétaire (canEdit), et le dit", async () => {
    const seed = seedTwoUsers();
    const fm = await forModel(seed.fake, seed.tokens.alice, "propose_rule", { ...rule(seed), boardId: seed.sharedB.board.id, trigger: { type: "card_created" }, actions: [{ type: "complexity.set", complexity: "light" }] });
    expect(fm).toMatchObject({ error: "not_owner" });
    expect(fm.message).toMatch(/propriétaire/);
  });

  it("refuse delete, les envois vers Discord/Slack/webhook et les adresses e-mail", async () => {
    const seed = seedTwoUsers();
    const fm = await forModel(seed.fake, seed.tokens.alice, "propose_rule", {
      ...rule(seed),
      actions: [
        { type: "delete" },
        { type: "notify_discord", destination_id: 3, template: "x" },
        { type: "call_webhook", destination_id: 4, template: "x" },
        { type: "notify_email", emails: ["paul@exemple.test"], template: "Écrire à paul@exemple.test" },
      ],
    });
    expect(fm).toMatchObject({ error: "invalid_rule" });
    expect(issueCodes(fm)).toEqual(
      expect.arrayContaining(["delete_forbidden", "outbound_destination_unsupported", "outbound_destination_unsupported", "recipients_by_member_id"]),
    );
  });

  it("vérifie le catalogue : déclencheur, conditions, champs, variables, limites", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const bad = await forModel(seed.fake, seed.tokens.alice, "propose_rule", {
      ...rule(seed),
      trigger: { type: "card_teleported" },
      conditions: [
        { type: "due_within_days", days: 9999 },
        { type: "has_label" },
        { type: "assigned_to", user_id: seed.users.lea.id },
        { type: "list_is", list_id: a.lists.todo.id, extra: 1 },
      ],
      actions: [{ type: "notify_email", member_ids: [seed.users.lea.id], template: "{{card.secret}}" }],
    });
    expect(issueCodes(bad).sort()).toEqual(["invalid_number", "missing_field", "missing_field", "unknown_field", "unknown_field", "unknown_trigger", "unknown_variable"].sort());

    const tooMany = await forModel(seed.fake, seed.tokens.alice, "propose_rule", {
      ...rule(seed),
      conditions: Array.from({ length: 9 }, () => ({ type: "has_assignee" })),
      actions: Array.from({ length: 11 }, () => ({ type: "complexity.set", complexity: "light" })),
    });
    expect(issueCodes(tooMany)).toEqual(expect.arrayContaining(["too_many_conditions", "too_many_actions"]));

    const unsupported = await forModel(seed.fake, seed.tokens.alice, "propose_rule", { ...rule(seed), trigger: { type: "external_post_published", platform: "x" } });
    expect(issueCodes(unsupported)).toEqual(["unsupported_field_kind"]);
  });

  it("une règle ne déclenche pas une règle : auto-déclenchement refusé, règles existantes signalées", async () => {
    const seed = seedTwoUsers();
    const a = seed.boardA;
    const loop = await forModel(seed.fake, seed.tokens.alice, "propose_rule", {
      ...rule(seed),
      trigger: { type: "label_added", label_id: a.labels.urgent.id },
      actions: [{ type: "labels.add", label_ids: [a.labels.urgent.id] }],
    });
    expect(issueCodes(loop)).toEqual(["self_trigger"]);

    seed.fake.addRule(a.board.id, "Urgent ⇒ priorité haute", { type: "label_added", label_id: a.labels.shipped.id }, [{ type: "priority.set", priority_id: a.priorities.high.id }]);
    const ok = await forModel(seed.fake, seed.tokens.alice, "propose_rule", rule(seed));
    expect(ok).toMatchObject({ proposed: true });
    // Les avertissements arrivent au modèle et au front par le résumé de la proposition.
    expect(ok.summary).toMatch(/Attention : .*ne déclenchera pas la règle « Urgent ⇒ priorité haute »/);
  });

  it("refuse au-delà de 40 règles par board", async () => {
    const seed = seedTwoUsers();
    for (let i = 0; i < 40; i++) seed.fake.addRule(seed.boardA.board.id, `R${i}`, { type: "card_created" }, [{ type: "complexity.set", complexity: "light" }], false);
    expect(await forModel(seed.fake, seed.tokens.alice, "propose_rule", rule(seed))).toMatchObject({ error: "rules_limit" });
  });

  it("fires : correspondance déclencheur ↔ action", () => {
    expect(fires({ type: "card_moved", list_id: 3 }, { type: "move", list_id: 3, placement: "top" })).toBe(true);
    expect(fires({ type: "card_moved", list_id: 3 }, { type: "move", list_id: 4, placement: "top" })).toBe(false);
    expect(fires({ type: "member_assigned" }, { type: "assign", user_ids: [1] })).toBe(true);
    expect(fires({ type: "label_removed", label_id: 5 }, { type: "labels.set", label_ids: [6] })).toBe(true);
    expect(fires({ type: "card_created" }, { type: "priority.set", priority_id: null })).toBe(false);
  });
});
