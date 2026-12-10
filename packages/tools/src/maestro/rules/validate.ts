/**
 * Validation d'une règle proposée contre le catalogue `GET /api/rules/catalog` et le board.
 * Pure. Rend le corps exact de `POST /api/boards/:boardId/rules` (noms d'Orqea) ou les problèmes.
 *
 * Garde-fous #407 vérifiés ici :
 *   - aucune action `delete` (ni aucune action interdite par le catalogue) ;
 *   - destinataires par id de membre du board, jamais par adresse ;
 *   - une règle ne déclenche pas une règle : une règle qui se déclencherait elle-même sur une
 *     cible précise est refusée ; les règles existantes qu'elle « toucherait » sont signalées
 *     (elles ne se déclencheront pas, Orqea ne chaîne pas les règles).
 */
import type { CardState, LabelInfo, ListInfo, MemberInfo, PriorityInfo } from "../board-data.js";
import type { ValidationIssue } from "../ports.js";
import { toBulkOperation } from "../plan/compile.js";
import { changeSchema, schemaIssues } from "../plan/schema.js";
import type { BulkOperation, Change } from "../plan/types.js";
import { makeChangeChecker } from "../plan/validate.js";
import { SUPPORTED_KINDS, modelFieldName, type FieldSpec, type RulesCatalog } from "./catalog.js";

export interface RuleInput {
  readonly boardId: number;
  readonly name: string;
  readonly trigger: { readonly type: string } & Readonly<Record<string, unknown>>;
  readonly conditions?: readonly unknown[] | undefined;
  readonly actions: readonly ({ readonly type: string } & Readonly<Record<string, unknown>>)[];
  readonly explanation: string;
}

export interface ExistingRule {
  readonly id: number | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly trigger: Readonly<Record<string, unknown>>;
  readonly actions: readonly unknown[];
}

export interface RuleBoardState {
  readonly lists: readonly ListInfo[];
  readonly labels: readonly LabelInfo[];
  readonly priorities: readonly PriorityInfo[];
  readonly members: readonly MemberInfo[];
  readonly cards: readonly CardState[];
  readonly existingRules: readonly ExistingRule[];
}

export type OrqeaAction = BulkOperation | { readonly type: "notify_email"; readonly user_ids: readonly number[]; readonly subject?: string; readonly template: string };

export interface RuleBody {
  readonly name: string;
  readonly trigger: Readonly<Record<string, unknown>>;
  readonly conditions?: readonly (readonly Readonly<Record<string, unknown>>[])[];
  readonly actions: readonly OrqeaAction[];
  readonly enabled: boolean;
}

export interface RuleWarning {
  readonly code: "no_cascade" | "no_cascade_self" | "duplicate_rule" | "catalog_snapshot_used";
  readonly message: string;
}

export type RuleValidation =
  | { readonly ok: true; readonly body: RuleBody; readonly warnings: readonly RuleWarning[] }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

const NOT_ON_BOARD = "n'appartient pas à ce board.";
const isRaw = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

export function validateRule(input: RuleInput, catalog: RulesCatalog, state: RuleBoardState, now: Date): RuleValidation {
  const issues: ValidationIssue[] = [];
  const push = (path: string, code: string, message: string) => issues.push({ path, code, message });

  const listIds = new Set(state.lists.map((l) => l.id));
  const labelIds = new Set(state.labels.map((l) => l.id));
  const priorityIds = new Set(state.priorities.map((p) => p.id));
  const memberIds = new Set(state.members.map((m) => m.id));
  const cardIds = new Set(state.cards.map((c) => c.id));

  /** Vérifie un champ selon son genre ; rend la valeur à envoyer à Orqea. */
  const checkField = (f: FieldSpec, value: unknown, path: string): unknown => {
    switch (f.kind) {
      case "list":
        if (!isId(value) || !listIds.has(value)) push(path, "unknown_list", `La liste ${String(value)} ${NOT_ON_BOARD}`);
        return value;
      case "label":
        if (!isId(value) || !labelIds.has(value)) push(path, "unknown_label", `L'étiquette ${String(value)} ${NOT_ON_BOARD}`);
        return value;
      case "labels":
        if (!Array.isArray(value) || value.length === 0) push(path, "invalid_field", "Liste d'ids d'étiquettes attendue.");
        else value.forEach((v, k) => !(isId(v) && labelIds.has(v)) && push(`${path}[${k}]`, "unknown_label", `L'étiquette ${String(v)} ${NOT_ON_BOARD}`));
        return value;
      case "member":
        if (!isId(value) || !memberIds.has(value)) push(path, "unknown_member", `Le membre ${String(value)} ${NOT_ON_BOARD}`);
        return value;
      case "priority":
        if (!isId(value) || !priorityIds.has(value)) push(path, "unknown_priority", `La priorité ${String(value)} ${NOT_ON_BOARD}`);
        return value;
      case "card":
        if (!isId(value) || !cardIds.has(value)) push(path, "unknown_card", `La carte ${String(value)} ${NOT_ON_BOARD}`);
        return value;
      case "complexity":
        if (typeof value !== "string" || !catalog.complexities.includes(value)) push(path, "unknown_complexity", `Valeurs admises : ${catalog.complexities.join(", ")}.`);
        return value;
      case "number": {
        const ok = typeof value === "number" && Number.isInteger(value) && (f.min === undefined || value >= f.min) && (f.max === undefined || value <= f.max);
        if (!ok) push(path, "invalid_number", `Entier attendu${f.min !== undefined ? ` entre ${f.min} et ${f.max ?? "∞"}` : ""}.`);
        return value;
      }
      case "text":
        if (typeof value !== "string" || value.trim().length === 0 || value.length > 200) push(path, "invalid_text", "Texte de 1 à 200 caractères attendu.");
        return value;
      default:
        push(path, "unsupported_field_kind", `Maestro V1 ne sait pas vérifier un champ « ${f.kind} » : proposez une autre règle.`);
        return value;
    }
  };

  /** Déclencheur ou condition : type connu, champs connus et valides, noms traduits pour Orqea. */
  const checkItem = (
    item: unknown,
    specs: readonly { type: string; fields: readonly FieldSpec[] }[],
    path: string,
    what: "trigger" | "condition",
  ): Record<string, unknown> | null => {
    if (!isRaw(item) || typeof item.type !== "string") {
      push(path, `invalid_${what}`, "Objet { type, …champs } attendu.");
      return null;
    }
    const spec = specs.find((s) => s.type === item.type);
    if (!spec) {
      push(`${path}.type`, `unknown_${what}`, `${what === "trigger" ? "Déclencheur" : "Condition"} inconnu : ${item.type}.`);
      return null;
    }
    const out: Record<string, unknown> = { type: spec.type };
    const allowed = new Set(["type", ...(what === "condition" ? ["negate"] : []), ...spec.fields.map(modelFieldName)]);
    for (const key of Object.keys(item)) {
      if (!allowed.has(key)) {
        const hint = key.startsWith("user_") ? ` (désignez un membre par ${key.replace(/^user/, "member")})` : "";
        push(`${path}.${key}`, "unknown_field", `Champ inconnu pour ${spec.type}${hint}.`);
      }
    }
    if (what === "condition" && item.negate !== undefined) {
      if (typeof item.negate !== "boolean") push(`${path}.negate`, "invalid_field", "negate est un booléen.");
      else out.negate = item.negate;
    }
    for (const f of spec.fields) {
      const name = modelFieldName(f);
      const value = item[name];
      if (value === undefined) {
        if (!f.optional) push(`${path}.${name}`, "missing_field", `Champ obligatoire pour ${spec.type}.`);
        continue;
      }
      if (!SUPPORTED_KINDS.has(f.kind)) {
        push(`${path}.${name}`, "unsupported_field_kind", `Maestro V1 ne propose pas de règle avec un champ « ${f.kind} ».`);
        continue;
      }
      out[f.name] = checkField(f, value, `${path}.${name}`);
    }
    return out;
  };

  // Déclencheur
  const trigger = checkItem(input.trigger, catalog.triggers, "trigger", "trigger");

  // Conditions : tableau plat = un groupe (ET) ; tableau de tableaux = groupes reliés par OU.
  let groups: Record<string, unknown>[][] | undefined;
  if (input.conditions && input.conditions.length > 0) {
    const raw = input.conditions;
    const nested = raw.every((g) => Array.isArray(g));
    if (!nested && raw.some((g) => Array.isArray(g))) {
      push("conditions", "invalid_conditions", "Mélange de conditions et de groupes : soit un tableau de conditions, soit un tableau de groupes.");
    } else {
      const rawGroups = (nested ? raw : [raw]) as unknown[][];
      if (rawGroups.length > catalog.limits.maxConditionGroups) {
        push("conditions", "too_many_groups", `Au plus ${catalog.limits.maxConditionGroups} groupes de conditions.`);
      }
      const total = rawGroups.reduce((n, g) => n + g.length, 0);
      if (total > catalog.limits.maxConditions) push("conditions", "too_many_conditions", `Au plus ${catalog.limits.maxConditions} conditions.`);
      groups = rawGroups.map((g, gi) => {
        if (g.length === 0) push(`conditions[${gi}]`, "empty_group", "Groupe de conditions vide.");
        return g.flatMap((c, ci) => {
          const out = checkItem(c, catalog.conditions, nested ? `conditions[${gi}][${ci}]` : `conditions[${ci}]`, "condition");
          return out ? [out] : [];
        });
      });
    }
  }

  // Actions
  if (input.actions.length > catalog.limits.maxActions) push("actions", "too_many_actions", `Au plus ${catalog.limits.maxActions} actions.`);
  const outboundTypes = new Set(catalog.outbound.actions.map((a) => a.type));
  const checkChange = makeChangeChecker({ ...state, complexities: catalog.complexities }, now, push);
  const actions: OrqeaAction[] = [];
  input.actions.forEach((a, i) => {
    const path = `actions[${i}]`;
    if (a.type === "delete" || catalog.forbiddenActions.includes(a.type)) {
      push(`${path}.type`, "delete_forbidden", "Action interdite dans une règle : Maestro ne supprime jamais.");
      return;
    }
    if (a.type === "notify_email") {
      const allowed = new Set(["type", "member_ids", "subject", "template"]);
      for (const k of Object.keys(a)) {
        if (!allowed.has(k)) push(`${path}.${k}`, k === "user_ids" || k === "emails" || k === "to" ? "recipients_by_member_id" : "unknown_field", "Destinataires : member_ids (ids de membres du board) uniquement.");
      }
      const ids = a.member_ids;
      if (!Array.isArray(ids) || ids.length === 0) push(`${path}.member_ids`, "recipients_by_member_id", "Destinataires : member_ids (ids de membres du board), jamais d'adresse.");
      else ids.forEach((m, k) => !(isId(m) && memberIds.has(m)) && push(`${path}.member_ids[${k}]`, "unknown_member", `Le membre ${String(m)} ${NOT_ON_BOARD}`));
      const template = a.template;
      if (typeof template !== "string" || template.trim().length === 0 || template.length > 2000) {
        push(`${path}.template`, "invalid_template", "Modèle de message de 1 à 2000 caractères attendu.");
      } else {
        for (const m of template.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
          if (!catalog.outbound.variables.includes(m[1] ?? "")) push(`${path}.template`, "unknown_variable", `Variable inconnue {{${m[1]}}} ; admises : ${catalog.outbound.variables.join(", ")}.`);
        }
      }
      const subject = a.subject;
      if (subject !== undefined && (typeof subject !== "string" || subject.length > 150)) push(`${path}.subject`, "invalid_text", "Sujet de 150 caractères au plus.");
      for (const v of [template, subject]) {
        if (typeof v === "string" && EMAIL_RE.test(v)) push(path, "recipients_by_member_id", "Aucune adresse e-mail dans une règle : désignez les membres par id.");
      }
      if (Array.isArray(ids) && ids.every(isId)) {
        actions.push({
          type: "notify_email",
          user_ids: ids,
          ...(typeof subject === "string" ? { subject } : {}),
          template: typeof template === "string" ? template : "",
        });
      }
      return;
    }
    if (outboundTypes.has(a.type)) {
      push(
        `${path}.type`,
        "outbound_destination_unsupported",
        "Maestro V1 ne propose pas d'envoi vers Discord, Slack ou un webhook (destinations inconnues de Maestro) : proposez notify_email vers des membres, ou laissez l'utilisateur ajouter cette action dans la fenêtre des règles.",
      );
      return;
    }
    const parsed = changeSchema.safeParse(a);
    if (!parsed.success) {
      for (const iss of schemaIssues(parsed.error, a)) issues.push({ ...iss, path: iss.path ? `${path}.${iss.path}` : path });
      return;
    }
    checkChange(parsed.data, path);
    actions.push(toBulkOperation(parsed.data as Change));
  });

  if (issues.length > 0 || !trigger) return { ok: false, issues };

  // Garde-fous #407 : une règle ne déclenche pas une règle.
  const warnings: RuleWarning[] = [];
  const bulkActions = actions.filter((a): a is BulkOperation => a.type !== "notify_email");
  const selfFire = bulkActions.find((a) => fires(trigger, a));
  if (selfFire) {
    if (GENERIC_TRIGGERS.has(String(trigger.type))) {
      warnings.push({ code: "no_cascade_self", message: "Les actions de la règle ne la redéclenchent pas : Orqea ne chaîne pas les règles." });
    } else {
      return {
        ok: false,
        issues: [{ path: "actions", code: "self_trigger", message: `L'action ${selfFire.type} correspond au déclencheur ${String(trigger.type)} de la même règle : la règle serait sans effet ou en boucle.` }],
      };
    }
  }
  for (const r of state.existingRules) {
    if (!r.enabled) continue;
    const hit = bulkActions.find((a) => fires(r.trigger, a));
    if (hit) warnings.push({ code: "no_cascade", message: `L'action ${hit.type} ne déclenchera pas la règle « ${r.name} » : une règle ne déclenche pas une règle.` });
    if (JSON.stringify(r.trigger) === JSON.stringify(trigger) && JSON.stringify(r.actions) === JSON.stringify(actions)) {
      warnings.push({ code: "duplicate_rule", message: `Une règle identique existe déjà : « ${r.name} ».` });
    }
  }

  return {
    ok: true,
    body: { name: input.name, trigger, ...(groups ? { conditions: groups } : {}), actions, enabled: true },
    warnings,
  };
}

/** Déclencheurs que n'importe quelle modification de carte déclenche. */
const GENERIC_TRIGGERS = new Set(["any_change", "card_updated"]);

/** Une action bulk déclencherait-elle ce déclencheur (noms de champs d'Orqea) ? */
export function fires(trigger: Readonly<Record<string, unknown>>, a: BulkOperation): boolean {
  const opt = (k: string) => trigger[k];
  const listIs = (id: unknown) => opt("list_id") === undefined || opt("list_id") === id;
  const labelIn = (ids: readonly number[]) => opt("label_id") === undefined || ids.includes(opt("label_id") as number);
  const userIn = (ids: readonly number[]) => opt("user_id") === undefined || ids.includes(opt("user_id") as number);
  switch (trigger.type) {
    case "any_change":
    case "card_updated":
      return true;
    case "card_moved":
      return a.type === "move" && listIs(a.list_id);
    case "label_added":
      return (a.type === "labels.add" || a.type === "labels.set") && labelIn(a.label_ids);
    case "label_removed":
      return a.type === "labels.remove" ? labelIn(a.label_ids) : a.type === "labels.set" && (opt("label_id") === undefined || !a.label_ids.includes(opt("label_id") as number));
    case "member_assigned":
      return a.type === "assign" && userIn(a.user_ids);
    case "member_unassigned":
      return a.type === "unassign" && userIn(a.user_ids);
    case "priority_changed":
      return a.type === "priority.set" && (opt("priority_id") === undefined || opt("priority_id") === a.priority_id);
    case "dates_changed":
      return a.type === "dates.set";
    default:
      return false;
  }
}

/** Lit `GET /api/boards/:id/rules` → `{ rules, canEdit }`. */
export function parseRules(body: unknown): { rules: ExistingRule[]; canEdit: boolean } {
  const b = isRaw(body) ? body : {};
  const list = Array.isArray(body) ? body : Array.isArray(b.rules) ? b.rules : [];
  return {
    canEdit: b.canEdit === true,
    rules: list.filter(isRaw).map((r) => ({
      id: isId(r.id) ? r.id : null,
      name: typeof r.name === "string" ? r.name : "",
      enabled: r.enabled !== false && r.enabled !== 0,
      trigger: isRaw(r.trigger) ? r.trigger : {},
      actions: Array.isArray(r.actions) ? r.actions : [],
    })),
  };
}
