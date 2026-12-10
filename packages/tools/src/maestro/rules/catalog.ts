/**
 * Catalogue des règles de board (#407) : types, lecture indulgente, description pour le modèle.
 *
 * Côté modèle, un champ de genre `member` s'appelle `member_id` (ou `member_ids`) au lieu de
 * `user_id` : aucun argument d'outil ne ressemble ainsi à une identité d'exécution. La traduction
 * vers les noms d'Orqea est faite par `validateRule`.
 */
export interface FieldSpec {
  readonly name: string;
  readonly kind: string;
  readonly optional?: boolean | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

export interface TriggerSpec {
  readonly type: string;
  readonly fields: readonly FieldSpec[];
}

export interface ConditionSpec {
  readonly type: string;
  readonly fields: readonly FieldSpec[];
  readonly readsText?: string | null | undefined;
}

export interface RulesCatalog {
  readonly triggers: readonly TriggerSpec[];
  readonly conditions: readonly ConditionSpec[];
  readonly forbiddenActions: readonly string[];
  readonly outbound: {
    readonly actions: readonly { readonly type: string; readonly channel: string }[];
    readonly variables: readonly string[];
  };
  readonly complexities: readonly string[];
  readonly limits: {
    readonly maxRulesPerBoard: number;
    readonly maxConditionGroups: number;
    readonly maxConditions: number;
    readonly maxActions: number;
  };
}

/** Genres de champ que Maestro V1 sait vérifier contre le board. Les autres sont refusés. */
export const SUPPORTED_KINDS = new Set(["list", "label", "labels", "member", "priority", "number", "text", "complexity", "card"]);

/** Nom d'un champ côté modèle. */
export function modelFieldName(f: FieldSpec): string {
  return f.kind === "member" ? f.name.replace(/^user/, "member") : f.name;
}

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

function parseFields(v: unknown): FieldSpec[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isRaw).flatMap((f) =>
    typeof f.name === "string" && typeof f.kind === "string"
      ? [
          {
            name: f.name,
            kind: f.kind,
            optional: f.optional === true,
            min: typeof f.min === "number" ? f.min : undefined,
            max: typeof f.max === "number" ? f.max : undefined,
          },
        ]
      : [],
  );
}

/** Lit le catalogue d'Orqea ; `null` s'il est illisible. */
export function parseCatalog(body: unknown): RulesCatalog | null {
  if (!isRaw(body) || !Array.isArray(body.triggers) || !Array.isArray(body.conditions)) return null;
  const limits = isRaw(body.limits) ? body.limits : {};
  const num = (v: unknown, d: number) => (typeof v === "number" && v > 0 ? v : d);
  const outbound = isRaw(body.outbound) ? body.outbound : {};
  return {
    triggers: body.triggers.filter(isRaw).flatMap((t) => (typeof t.type === "string" ? [{ type: t.type, fields: parseFields(t.fields) }] : [])),
    conditions: body.conditions
      .filter(isRaw)
      .flatMap((c) => (typeof c.type === "string" ? [{ type: c.type, fields: parseFields(c.fields), readsText: typeof c.readsText === "string" ? c.readsText : null }] : [])),
    forbiddenActions: Array.isArray(body.forbiddenActions) ? body.forbiddenActions.filter((x): x is string => typeof x === "string") : ["delete"],
    outbound: {
      actions: Array.isArray(outbound.actions)
        ? outbound.actions.filter(isRaw).flatMap((a) => (typeof a.type === "string" ? [{ type: a.type, channel: typeof a.channel === "string" ? a.channel : "" }] : []))
        : [],
      variables: Array.isArray(outbound.variables) ? outbound.variables.filter((x): x is string => typeof x === "string") : [],
    },
    complexities: Array.isArray(body.complexities) ? body.complexities.filter((x): x is string => typeof x === "string") : [],
    limits: {
      maxRulesPerBoard: num(limits.maxRulesPerBoard, 40),
      maxConditionGroups: num(limits.maxConditionGroups, 6),
      maxConditions: num(limits.maxConditions, 8),
      maxActions: num(limits.maxActions, 10),
    },
  };
}

const describeFields = (fields: readonly FieldSpec[]) =>
  fields.length === 0
    ? ""
    : `(${fields
        .filter((f) => SUPPORTED_KINDS.has(f.kind))
        .map((f) => `${modelFieldName(f)}${f.optional ? "?" : ""}:${f.kind}${f.min !== undefined ? ` ${f.min}..${f.max ?? ""}` : ""}`)
        .join(", ")})`;

/** Déclencheurs que Maestro V1 peut proposer : tous leurs champs obligatoires sont vérifiables. */
export function supportedTriggers(c: RulesCatalog): TriggerSpec[] {
  return c.triggers.filter((t) => t.fields.every((f) => f.optional || SUPPORTED_KINDS.has(f.kind)));
}

export function supportedConditions(c: RulesCatalog): ConditionSpec[] {
  return c.conditions.filter((t) => t.fields.every((f) => f.optional || SUPPORTED_KINDS.has(f.kind)));
}

/** Résumé compact du catalogue pour la description de l'outil (stable, issu de la copie). */
export function describeCatalog(c: RulesCatalog): string {
  const triggers = supportedTriggers(c).map((t) => `${t.type}${describeFields(t.fields)}`).join("; ");
  const conditions = supportedConditions(c).map((t) => `${t.type}${describeFields(t.fields)}`).join("; ");
  return [
    `Déclencheurs : ${triggers}.`,
    `Conditions (champ negate?:boolean possible) : ${conditions}.`,
    `Limites : ${c.limits.maxActions} actions, ${c.limits.maxConditions} conditions, ${c.limits.maxConditionGroups} groupes, ${c.limits.maxRulesPerBoard} règles par board.`,
    `Variables des modèles de message : ${c.outbound.variables.map((v) => `{{${v}}}`).join(", ")}.`,
  ].join(" ");
}
