/**
 * Validation minimale des arguments fournis par le modèle, contre le schéma (fermé) de l'outil.
 * Les arguments du modèle sont une donnée non fiable : rien n'est transmis à Orqea sans passer ici.
 */

import type { JsonSchemaProperty, ToolInputSchema } from "./types.js";

export type ValidationResult = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

function checkProperty(name: string, schema: JsonSchemaProperty, value: unknown): string | null {
  switch (schema.type) {
    case "string": {
      if (typeof value !== "string") return `« ${name} » doit être une chaîne`;
      if (schema.minLength !== undefined && value.length < schema.minLength) return `« ${name} » est trop court`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return `« ${name} » est trop long`;
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
        return `« ${name} » a un format invalide`;
      }
      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        return `« ${name} » doit valoir ${schema.enum.map((v) => `« ${v} »`).join(" ou ")}`;
      }
      return null;
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) return `« ${name} » doit être un entier`;
      if (schema.minimum !== undefined && value < schema.minimum) return `« ${name} » est trop petit`;
      if (schema.maximum !== undefined && value > schema.maximum) return `« ${name} » est trop grand`;
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : `« ${name} » doit être un booléen`;
    case "array": {
      if (!Array.isArray(value)) return `« ${name} » doit être une liste`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return `« ${name} » a trop d'éléments`;
      for (const [index, item] of value.entries()) {
        const problem = checkProperty(`${name}[${index}]`, schema.items, item);
        if (problem) return problem;
      }
      return null;
    }
  }
}

export function validateArgs(schema: ToolInputSchema, input: unknown): ValidationResult {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "les arguments doivent être un objet" };
  }
  const args = input as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (!(key in schema.properties)) return { ok: false, reason: `argument inconnu « ${key} »` };
  }
  for (const key of schema.required) {
    if (args[key] === undefined) return { ok: false, reason: `argument « ${key} » manquant` };
  }
  for (const [key, property] of Object.entries(schema.properties)) {
    if (args[key] === undefined) continue;
    const problem = checkProperty(key, property, args[key]);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true, value: { ...args } };
}
