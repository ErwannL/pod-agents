// Test de schéma (cahier « Qualité », SEC-04) : échoue si un schéma d'outil expose un identifiant
// d'utilisateur, de propriétaire ou un jeton, ou si `orqea_api` est enregistré.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FORBIDDEN_TOOL_NAMES } from "@pod/core";
import {
  FORBIDDEN_PROPERTY_PATTERNS,
  ToolRegistry,
  createDefaultRegistry,
  defineTool,
  jsonSchemaOf,
  schemaPropertyNames,
} from "@pod/tools";

const registry = createDefaultRegistry();

describe("schémas des outils enregistrés", () => {
  it("n'enregistrent jamais orqea_api ni un outil générique", () => {
    for (const name of FORBIDDEN_TOOL_NAMES) expect(registry.has(name), name).toBe(false);
    expect(registry.names()).not.toContain("orqea_api");
  });

  it.each(registry.names())("%s : aucune propriété userId, id de propriétaire ou jeton", (name) => {
    const schema = jsonSchemaOf(registry.get(name)!);
    const props = schemaPropertyNames(schema);
    for (const prop of props) {
      for (const pattern of FORBIDDEN_PROPERTY_PATTERNS) {
        expect(pattern.test(prop), `${name}.${prop} correspond à ${pattern}`).toBe(false);
      }
    }
    // Ceinture et bretelles : un mot interdit ne figure nulle part dans le schéma sérialisé.
    const text = JSON.stringify(schema).toLowerCase();
    for (const word of ["userid", "user_id", "ownerid", "owner_id", "token", "password", "apikey", "api_key"]) {
      expect(text.includes(word), `${name} : « ${word} » dans le schéma`).toBe(false);
    }
  });

  it.each(registry.names())("%s : objet strict (aucune propriété en plus)", (name) => {
    const schema = jsonSchemaOf(registry.get(name)!);
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
  });
});

describe("le registre refuse", () => {
  const handler = async () => ({});

  it("d'enregistrer orqea_api", () => {
    const reg = new ToolRegistry();
    expect(() =>
      reg.register(
        defineTool({
          name: "orqea_api",
          level: "read",
          description: "Passe-plat",
          input: z.strictObject({ method: z.string(), path: z.string(), body: z.unknown() }),
          handler,
        }),
      ),
    ).toThrow(/SEC-04/);
  });

  it.each([
    ["userId", z.strictObject({ userId: z.number() })],
    ["user_id", z.strictObject({ user_id: z.number() })],
    ["ownerId", z.strictObject({ ownerId: z.number() })],
    ["boardOwner", z.strictObject({ boardOwner: z.number() })],
    ["token", z.strictObject({ token: z.string() })],
    ["accessToken", z.strictObject({ accessToken: z.string() })],
    ["apiKey", z.strictObject({ apiKey: z.string() })],
    ["imbriqué : filter.user_id", z.strictObject({ filter: z.strictObject({ user_id: z.number() }) })],
  ])("un schéma qui expose %s", (_label, input) => {
    const reg = new ToolRegistry();
    expect(() => reg.register(defineTool({ name: "list_things", level: "read", description: "Test", input, handler }))).toThrow();
  });

  it.each([
    ["url", z.strictObject({ url: z.string() })],
    ["method + path", z.strictObject({ method: z.string(), endpoint: z.string() })],
    ["sql", z.strictObject({ sql: z.string() })],
  ])("un outil générique (%s)", (_label, input) => {
    const reg = new ToolRegistry();
    expect(() => reg.register(defineTool({ name: "run_query", level: "read", description: "Test", input, handler }))).toThrow(/SEC-04/);
  });

  it("un schéma non strict (propriétés en plus admises)", () => {
    const reg = new ToolRegistry();
    expect(() =>
      reg.register(defineTool({ name: "list_things", level: "read", description: "Test", input: z.object({ q: z.string() }), handler })),
    ).toThrow(/strict/);
  });
});
