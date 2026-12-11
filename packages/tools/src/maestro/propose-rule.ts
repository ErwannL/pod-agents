import { buildProposal, defineOperation } from "@pod/proposals";
import { z } from "zod";
import { failure, failureFromError, isFailure, loadSnapshot, openBoard, routeUnavailable } from "./board-data.ts";
import { defineMaestroTool, type MaestroToolContext, type ProposeOutcome, type ToolFailure } from "./ports.ts";
import { describeCatalog, parseCatalog, type RulesCatalog } from "./rules/catalog.ts";
import { RULES_CATALOG_SNAPSHOT } from "./rules/catalog-snapshot.ts";
import { parseRules, validateRule, type RuleBody, type RuleWarning } from "./rules/validate.ts";
import { WRITE_ROUTES } from "./routes.ts";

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

/**
 * Une règle proposée = UNE proposition `@pod/proposals` :
 *   call = POST /api/boards/:boardId/rules   (route existante, propriétaire seulement)
 *   operation = "rule.create"
 *   body = la règle exacte au format d'Orqea (`RuleBody` : name, trigger, conditions, actions, enabled)
 * Le front ouvre la fenêtre des règles pré-remplie avec `call.body` ; l'utilisateur l'active en
 * l'enregistrant. L'explication et les avertissements sont dans `summary` (carte de confirmation).
 */
const ruleItem = z.looseObject({ type: z.string().min(1).max(60) });
export const ruleBodySchema = z.strictObject({
  name: z.string().min(1).max(100),
  trigger: ruleItem,
  conditions: z.array(z.array(ruleItem).max(50)).max(50).optional(),
  actions: z
    .array(ruleItem.refine((a) => a.type !== "delete", "delete est interdit"))
    .min(1)
    .max(50),
  enabled: z.boolean(),
});

interface RuleSummaryParams extends Record<string, string | number> {
  boardId: number;
  board: string;
  explanation: string;
  warnings: string;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export const RULE_OPERATION = defineOperation({
  key: "rule.create",
  method: "POST",
  path: WRITE_ROUTES.createRuleTemplate,
  body: ruleBodySchema,
  summary: (p: RuleSummaryParams, body: z.output<typeof ruleBodySchema>, locale: string) => {
    const en = locale.startsWith("en");
    const head = en
      ? `Rule "${clip(body.name, 100)}" for board "${clip(p.board, 60)}" (opens pre-filled in the rules window):`
      : `Règle « ${clip(body.name, 100)} » pour le board « ${clip(p.board, 60)} » (ouverte pré-remplie dans la fenêtre des règles) :`;
    const warn = p.warnings ? ` ${en ? "Warning" : "Attention"} : ${clip(p.warnings, 160)}` : "";
    return clip(`${head} ${clip(p.explanation, Math.max(60, 500 - head.length - warn.length - 2))}${warn}`, 500);
  },
});

export type RuleProposalBody = RuleBody;

async function readCatalog(ctx: MaestroToolContext): Promise<{ catalog: RulesCatalog; snapshot: boolean }> {
  try {
    const live = parseCatalog(await ctx.orqea.get("getRulesCatalog"));
    if (live) return { catalog: live, snapshot: false };
  } catch (err) {
    if (!routeUnavailable(err)) throw err;
  }
  return { catalog: RULES_CATALOG_SNAPSHOT, snapshot: true };
}

const rejected = (f: ToolFailure): ProposeOutcome => ({ kind: "rejected", failure: f });

export const proposeRule = defineMaestroTool({
  name: "propose_rule",
  level: "propose",
  activity: { fr: "prépare une règle…", en: "is drafting a rule…" },
  description: [
    "Propose une règle d'automatisation de board (#407), validée contre le catalogue d'Orqea puis ouverte pré-remplie",
    "dans la fenêtre des règles : l'utilisateur l'active en l'enregistrant. Rien n'est créé par Maestro.",
    "Seul le propriétaire du board peut créer une règle : si l'outil répond not_owner, dites-le simplement.",
    "Membres désignés par member_id / member_ids (ids de list_members), jamais par adresse. Aucune action delete.",
    "Maestro V1 ne propose pas d'action vers Discord, Slack ou un webhook. Une règle ne déclenche jamais une autre règle.",
    describeCatalog(RULES_CATALOG_SNAPSHOT),
  ].join(" "),
  schema: proposeRuleSchema,
  handler: async (input, ctx): Promise<ProposeOutcome> => {
    const opened = await openBoard(ctx, input.boardId);
    if (isFailure(opened)) return rejected(opened);

    let rulesInfo: ReturnType<typeof parseRules>;
    let catalog: RulesCatalog;
    let snapshotUsed: boolean;
    try {
      rulesInfo = parseRules(await ctx.orqea.get("listBoardRules", { boardId: input.boardId }));
      ({ catalog, snapshot: snapshotUsed } = await readCatalog(ctx));
    } catch (err) {
      return rejected(failureFromError(err));
    }
    if (!rulesInfo.canEdit) {
      return rejected(
        failure(
          "not_owner",
          "Seul le propriétaire du board peut créer une règle. Dites-le à l'utilisateur et proposez-lui de transmettre l'idée au propriétaire ; ne proposez pas la règle.",
        ),
      );
    }
    if (rulesInfo.rules.length >= catalog.limits.maxRulesPerBoard) {
      return rejected(failure("rules_limit", `Ce board a déjà ${rulesInfo.rules.length} règles (limite : ${catalog.limits.maxRulesPerBoard}).`));
    }

    const needsCards = JSON.stringify([input.trigger, input.conditions ?? []]).includes("card_id");
    const snap = await loadSnapshot(ctx, opened, { lists: true, labels: true, priorities: true, members: true, cards: needsCards });
    if (isFailure(snap)) return rejected(snap);

    const now = ctx.now();
    const result = validateRule(input, catalog, { ...(snap), existingRules: rulesInfo.rules }, now);
    if (!result.ok) {
      return rejected({
        ...failure("invalid_rule", "Règle non proposée : corrigez les problèmes listés puis reproposez-la."),
        issues: result.issues,
      });
    }
    const warnings: RuleWarning[] = snapshotUsed
      ? [...result.warnings, { code: "catalog_snapshot_used", message: "Catalogue d'Orqea illisible : validation faite sur sa copie du 2026-12-10 ; Orqea revalide à l'enregistrement." }]
      : [...result.warnings];
    const proposal = buildProposal(RULE_OPERATION, {
      agentId: ctx.agentId,
      tool: "propose_rule",
      params: { boardId: input.boardId, board: opened.board.title, explanation: input.explanation, warnings: warnings.map((w) => w.message).join(" ; ") },
      body: result.body,
      locale: ctx.locale,
      now,
    });
    return { kind: "proposal", proposal };
  },
});
