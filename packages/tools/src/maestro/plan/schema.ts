/**
 * Schéma des arguments de `propose_plan`, tels que le modèle les écrit.
 * La validation **sémantique** (ids du board, dates, limites…) est dans `validate.ts`.
 */
import { z } from "zod";
import { LIMITS } from "../limits.js";
import type { ValidationIssue } from "../ports.js";

const id = () => z.number().int().positive();
const ids = () => z.array(id()).min(1).max(50);
const dateTime = () =>
  z.iso
    .datetime({ offset: true, error: "Date ISO 8601 complète avec fuseau attendue, ex. 2027-01-15T17:00:00+01:00." })
    .nullable()
    .optional();

const CHANGE_TYPES = [
  "move",
  "assign",
  "unassign",
  "labels.add",
  "labels.remove",
  "labels.set",
  "priority.set",
  "complexity.set",
  "dates.set",
  "title.prefix",
  "title.suffix",
  "title.replace",
  "checklist.addItem",
] as const;

export const changeSchema = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("move"), list_id: id(), placement: z.enum(["top", "bottom"]).default("bottom") }).strict(),
    z.object({ type: z.literal("assign"), member_ids: ids() }).strict(),
    z.object({ type: z.literal("unassign"), member_ids: ids() }).strict(),
    z.object({ type: z.literal("labels.add"), label_ids: ids() }).strict(),
    z.object({ type: z.literal("labels.remove"), label_ids: ids() }).strict(),
    z.object({ type: z.literal("labels.set"), label_ids: z.array(id()).max(50) }).strict(),
    z.object({ type: z.literal("priority.set"), priority_id: id().nullable() }).strict(),
    z.object({ type: z.literal("complexity.set"), complexity: z.string().max(40).nullable() }).strict(),
    z
      .object({
        type: z.literal("dates.set"),
        start_datetime: dateTime(),
        end_datetime: dateTime().describe("Échéance."),
        reminder_minutes: z.number().int().min(0).max(525_600).nullable().optional(),
      })
      .strict(),
    z.object({ type: z.literal("title.prefix"), text: z.string().min(1).max(60) }).strict(),
    z.object({ type: z.literal("title.suffix"), text: z.string().min(1).max(60) }).strict(),
    z.object({ type: z.literal("title.replace"), search: z.string().min(1).max(LIMITS.maxTitleLength), replace: z.string().max(LIMITS.maxTitleLength) }).strict(),
    z.object({ type: z.literal("checklist.addItem"), text: z.string().trim().min(1).max(LIMITS.maxChecklistItemLength) }).strict(),
  ],
  {
    error: (iss) => {
      const t = typeof iss.input === "object" && iss.input !== null ? (iss.input as { type?: unknown }).type : undefined;
      if (t === "delete") return "delete est interdit : Maestro ne supprime jamais. Proposez l'action « archive » sur la carte.";
      if (t === "description.set") {
        return "description.set est refusé sur une carte existante (la description serait écrasée sans annulation possible).";
      }
      return `Type de changement inconnu. Types admis : ${CHANGE_TYPES.join(", ")}.`;
    },
  },
);

const reason = () =>
  z
    .string()
    .trim()
    .min(3, { error: "Chaque opération porte une raison courte." })
    .max(LIMITS.maxReasonLength)
    .describe("Raison courte, dans la langue de l'utilisateur (ex. « échéance avant celle de la carte dont elle dépend »).");

export const operationSchema = z.discriminatedUnion(
  "action",
  [
    z
      .object({
        action: z.literal("create"),
        listId: id().describe("Liste où créer la carte."),
        title: z.string().trim().min(1).max(LIMITS.maxTitleLength),
        description: z.string().max(LIMITS.maxDescriptionLength).optional(),
        changes: z
          .array(changeSchema)
          .max(LIMITS.maxChangesPerCard)
          .default([])
          .describe("Attributs de la carte créée : assign, labels.add, labels.set, priority.set, complexity.set, dates.set, checklist.addItem."),
        reason: reason(),
      })
      .strict(),
    z
      .object({
        action: z.literal("update"),
        cardId: id(),
        changes: z.array(changeSchema).min(1).max(LIMITS.maxChangesPerCard),
        reason: reason(),
      })
      .strict(),
    z
      .object({
        action: z.literal("archive").describe("Range la carte dans la liste d'archives du board (créée si besoin). Jamais de suppression."),
        cardId: id(),
        reason: reason(),
      })
      .strict(),
  ],
  {
    error: (iss) => {
      const a = typeof iss.input === "object" && iss.input !== null ? (iss.input as { action?: unknown }).action : undefined;
      if (a === "delete") return "delete est interdit : Maestro ne supprime jamais. Utilisez action « archive ».";
      return "action attendue : create, update ou archive.";
    },
  },
);

export const proposePlanSchema = z
  .object({
    boardId: id().describe("Board concerné : toutes les cartes, listes, étiquettes, priorités et membres cités doivent lui appartenir."),
    title: z.string().trim().min(3).max(120).describe("Titre court du plan, dans la langue de l'utilisateur."),
    summary: z.string().trim().min(10).max(LIMITS.maxSummaryLength).describe("Ce que fait le plan et pourquoi, chiffré quand c'est pertinent."),
    operations: z
      .array(operationSchema)
      .min(1)
      .max(LIMITS.maxOperations, { error: `Au plus ${LIMITS.maxOperations} opérations par plan : proposez le reste dans un second plan.` }),
  })
  .strict();

export type PlanInput = z.output<typeof proposePlanSchema>;
export type OperationInput = PlanInput["operations"][number];
export type ChangeInput = z.output<typeof changeSchema>;

const formatPath = (path: readonly PropertyKey[]): string =>
  path.reduce<string>((acc, k) => (typeof k === "number" ? `${acc}[${k}]` : acc ? `${acc}.${String(k)}` : String(k)), "");

function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let cur: unknown = root;
  for (const k of path) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[k];
  }
  return cur;
}

/**
 * Traduit les erreurs de schéma en problèmes lisibles par le modèle. Une tentative de `delete`
 * reçoit le code `delete_forbidden` (testé), quel que soit l'endroit où elle apparaît.
 */
export function schemaIssues(error: z.ZodError, raw: unknown): ValidationIssue[] {
  return error.issues.map((iss) => {
    const v = valueAt(raw, iss.path);
    const forbidden = v === "delete" || (typeof v === "object" && v !== null && ((v as { type?: unknown }).type === "delete" || (v as { action?: unknown }).action === "delete"));
    return {
      path: formatPath(iss.path),
      code: forbidden ? "delete_forbidden" : `schema.${iss.code}`,
      message: iss.message,
    };
  });
}
