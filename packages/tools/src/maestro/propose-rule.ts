import { z } from "zod";
import { failure, failureFromError, isFailure, loadSnapshot, openBoard } from "./board-data.ts";
import { defineMaestroTool, OrqeaHttpError, type MaestroToolContext, type ProposeOutcome, type ToolFailure } from "./ports.ts";
import { MAESTRO_AGENT_HEADER, MAESTRO_PROPOSAL_HEADER } from "./plan/proposal.ts";
import { describeCatalog, parseCatalog, type RulesCatalog } from "./rules/catalog.ts";
import { RULES_CATALOG_SNAPSHOT } from "./rules/catalog-snapshot.ts";
import { parseRules, validateRule, type RuleBody, type RuleWarning } from "./rules/validate.ts";
import { LIMITS } from "./limits.ts";
import { ROUTES, WRITE_ROUTES } from "./routes.ts";

const fieldValue = z.union([z.number(), z.string(), z.boolean(), z.array(z.number())]);
const item = () => z.object({ type: z.string().min(1).max(60) }).catchall(fieldValue);
const condition = () => z.object({ type: z.string().min(1).max(60), negate: z.boolean().optional() }).catchall(fieldValue);

export const proposeRuleSchema = z
  .object({
    boardId: z.number().int().positive().describe("Board de la règle. Seul son propriétaire peut créer une règle."),
    name: z.string().trim().min(3).max(100).describe("Nom de la règle, dans la langue de l'utilisateur."),
    trigger: item().describe("{ type, …champs } d'un déclencheur du catalogue (ex. { type: \"card_moved\", list_id: 12 })."),
    conditions: z
      .union([z.array(condition()), z.array(z.array(condition()))])
      .optional()
      .describe("Tableau de conditions (toutes vraies), ou tableau de groupes (un groupe vrai suffit)."),
    actions: z
      .array(z.object({ type: z.string().min(1).max(60) }).catchall(z.unknown()))
      .min(1)
      .describe(
        "Opérations du catalogue bulk (move, assign/unassign avec member_ids, labels.add|remove|set, priority.set, complexity.set, dates.set, title.*, checklist.addItem), " +
          "ou notify_email { member_ids, subject?, template }. Jamais delete.",
      ),
    explanation: z.string().trim().min(10).max(600).describe("Pourquoi cette règle, en une ou deux phrases, pour l'utilisateur."),
  })
  .strict();

export interface RuleProposal {
  readonly type: "maestro.rule";
  readonly version: 1;
  readonly id: string;
  readonly agent: "maestro";
  readonly createdAt: string;
  /** Au-delà, le front n'ouvre plus la règle pré-remplie. */
  readonly expiresAt: string;
  readonly board: { readonly id: number; readonly title: string };
  readonly explanation: string;
  /** Requête exacte de création ; le front pré-remplit la fenêtre des règles avec `body`. */
  readonly request: { readonly method: "POST"; readonly path: string; readonly body: RuleBody };
  readonly warnings: readonly RuleWarning[];
  readonly names: {
    readonly lists: Readonly<Record<string, string>>;
    readonly labels: Readonly<Record<string, string>>;
    readonly priorities: Readonly<Record<string, string>>;
    readonly members: Readonly<Record<string, string>>;
  };
  readonly headers: Readonly<Record<string, string>>;
  /** La règle s'ouvre pré-remplie dans la fenêtre des règles ; l'utilisateur l'active en l'enregistrant. */
  readonly presentation: "rules_modal_prefilled";
}

async function readCatalog(ctx: MaestroToolContext): Promise<{ catalog: RulesCatalog; snapshot: boolean }> {
  try {
    const live = parseCatalog(await ctx.orqea.get(ROUTES.rulesCatalog()));
    if (live) return { catalog: live, snapshot: false };
  } catch (err) {
    if (!(err instanceof OrqeaHttpError) || err.status === 401) throw err;
  }
  return { catalog: RULES_CATALOG_SNAPSHOT, snapshot: true };
}

const record = (items: readonly { id: number; title?: string; name?: string }[]) => Object.fromEntries(items.map((i) => [String(i.id), i.title ?? i.name ?? ""]));

const rejected = (f: ToolFailure): ProposeOutcome<RuleProposal> => ({ kind: "rejected", forModel: f });

export const proposeRule = defineMaestroTool({
  name: "propose_rule",
  level: "propose",
  description: [
    "Propose une règle d'automatisation de board (#407), validée contre le catalogue d'Orqea puis ouverte pré-remplie",
    "dans la fenêtre des règles : l'utilisateur l'active en l'enregistrant. Rien n'est créé par Maestro.",
    "Seul le propriétaire du board peut créer une règle : si l'outil répond not_owner, dites-le simplement.",
    "Membres désignés par member_id / member_ids (ids de list_members), jamais par adresse. Aucune action delete.",
    "Maestro V1 ne propose pas d'action vers Discord, Slack ou un webhook. Une règle ne déclenche jamais une autre règle.",
    describeCatalog(RULES_CATALOG_SNAPSHOT),
  ].join(" "),
  schema: proposeRuleSchema,
  handler: async (input, ctx): Promise<ProposeOutcome<RuleProposal>> => {
    const opened = await openBoard(ctx, input.boardId);
    if (isFailure(opened)) return rejected(opened);

    let rulesInfo: ReturnType<typeof parseRules>;
    let catalog: RulesCatalog;
    let snapshotUsed: boolean;
    try {
      rulesInfo = parseRules(await ctx.orqea.get(ROUTES.rules(input.boardId)));
      ({ catalog, snapshot: snapshotUsed } = await readCatalog(ctx));
    } catch (err) {
      return rejected(failureFromError(err, ctx));
    }
    if (!rulesInfo.canEdit) {
      return rejected(
        failure(
          "not_owner",
          "Seul le propriétaire du board peut créer une règle. Dites-le à l'utilisateur et proposez-lui de transmettre l'idée au propriétaire ; ne proposez pas la règle.",
          ctx,
        ),
      );
    }
    if (rulesInfo.rules.length >= catalog.limits.maxRulesPerBoard) {
      return rejected(failure("rules_limit", `Ce board a déjà ${rulesInfo.rules.length} règles (limite : ${catalog.limits.maxRulesPerBoard}).`, ctx));
    }

    const needsCards = JSON.stringify([input.trigger, input.conditions ?? []]).includes("card_id");
    const snap = await loadSnapshot(ctx, opened, { lists: true, labels: true, priorities: true, members: true, cards: needsCards });
    if (isFailure(snap)) return rejected(snap);

    const now = ctx.now();
    const result = validateRule(input, catalog, { ...(snap), existingRules: rulesInfo.rules }, now);
    if (!result.ok) {
      return rejected({
        ...failure("invalid_rule", "Règle non proposée : corrigez les problèmes listés puis reproposez-la.", ctx),
        issues: result.issues,
      });
    }
    const warnings: RuleWarning[] = snapshotUsed
      ? [...result.warnings, { code: "catalog_snapshot_used", message: "Catalogue d'Orqea illisible : validation faite sur sa copie du 2026-12-10 ; Orqea revalide à l'enregistrement." }]
      : [...result.warnings];
    const id = ctx.newId();
    const proposal: RuleProposal = {
      type: "maestro.rule",
      version: 1,
      id,
      agent: "maestro",
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + LIMITS.proposalTtlMs).toISOString(),
      board: opened.board,
      explanation: input.explanation,
      request: { method: "POST", path: WRITE_ROUTES.createRule(input.boardId), body: result.body },
      warnings,
      names: { lists: record(snap.lists), labels: record(snap.labels), priorities: record(snap.priorities), members: record(snap.members) },
      headers: { [MAESTRO_AGENT_HEADER]: "maestro", [MAESTRO_PROPOSAL_HEADER]: id },
      presentation: "rules_modal_prefilled",
    };
    return {
      kind: "proposal",
      proposal,
      forModel: {
        ok: true,
        status: "proposed",
        proposalId: id,
        now: now.toISOString(),
        message: "Règle valide, ouverte pré-remplie dans la fenêtre des règles : l'utilisateur l'active en l'enregistrant. Expliquez-la en une ou deux phrases.",
        warnings: warnings.map((w) => w.message),
      },
    };
  },
});
