import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCastorConfig } from "../config.js";
import { castorAgentConfig } from "../definition.js";
import {
  ALL_CASTOR_TOOLS,
  castorToolsFor,
  FORBIDDEN_TOOL_NAMES,
  type JsonSchemaProperty,
  type ToolInputSchema,
} from "../tools.js";

const here = dirname(fileURLToPath(import.meta.url));

/** Noms de propriétés interdits dans un schéma d'outil : identité, propriétaire, jeton, secret. */
const FORBIDDEN_PROPERTY = /user.?id|owner|token|secret|password|passphrase|api.?key|authorization|credential|cookie|session|scope|github|bearer|jwt/i;

function propertyNames(schema: ToolInputSchema): string[] {
  const names: string[] = [];
  const visit = (name: string, property: JsonSchemaProperty) => {
    names.push(name);
    if (property.type === "array") visit(`${name}[]`, property.items);
  };
  for (const [name, property] of Object.entries(schema.properties)) visit(name, property);
  return names;
}

const COMBINATIONS = [
  { planFirst: false, ciRepair: false },
  { planFirst: true, ciRepair: false },
  { planFirst: false, ciRepair: true },
  { planFirst: true, ciRepair: true },
];

describe("schémas des outils de Castor", () => {
  it.each(ALL_CASTOR_TOOLS.map((tool) => [tool.name, tool] as const))("%s : schéma fermé, sans identifiant ni jeton", (_name, tool) => {
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.additionalProperties).toBe(false);
    for (const required of tool.inputSchema.required) expect(Object.keys(tool.inputSchema.properties)).toContain(required);
    for (const name of propertyNames(tool.inputSchema)) expect(name).not.toMatch(FORBIDDEN_PROPERTY);
    // Aucune propriété « libre » qui permettrait de viser un autre dépôt ou une autre branche.
    for (const name of Object.keys(tool.inputSchema.properties)) {
      expect(name).not.toMatch(/repo|branch|url|host|owner|board/i);
    }
  });

  it("aucune description de propriété n'invite à fournir un identifiant d'utilisateur ou un jeton", () => {
    for (const tool of ALL_CASTOR_TOOLS) {
      for (const property of Object.values(tool.inputSchema.properties)) {
        expect(property.description ?? "").not.toMatch(/jeton|token|identifiant (de l.)?utilisateur|user.?id|mot de passe/i);
      }
    }
  });

  it("orqea_api et les outils hors périmètre ne sont jamais enregistrés, quelle que soit la configuration", () => {
    for (const combination of COMBINATIONS) {
      const names = castorToolsFor(combination).map((tool) => tool.name);
      for (const forbidden of FORBIDDEN_TOOL_NAMES) expect(names).not.toContain(forbidden);
      expect(names).not.toContain("orqea_api");
      for (const name of names) expect(name).not.toMatch(/push|merge|shell|exec|sql|http|api$/);
    }
  });

  it("niveaux : une écriture visible passe par une proposition `propose_*`, jamais par un outil de lecture", () => {
    for (const tool of ALL_CASTOR_TOOLS) {
      expect(tool.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
      if (tool.effect === "proposal") {
        expect(tool.level).toBe("propose");
        expect(tool.name.startsWith("propose_")).toBe(true);
      } else {
        expect(tool.level).toBe("read");
        expect(tool.name.startsWith("propose_")).toBe(false);
      }
    }
    expect(ALL_CASTOR_TOOLS.find((tool) => tool.name === "propose_pull_request")?.level).toBe("propose");
  });

  it("V1 expose exactement les outils du cahier ; V2 et V3 sont derrière la configuration", () => {
    expect(castorToolsFor({ planFirst: false, ciRepair: false }).map((tool) => tool.name)).toEqual([
      "get_task",
      "list_tree",
      "read_file",
      "search_repo",
      "apply_patch",
      "finish",
      "propose_pull_request",
    ]);
    expect(castorToolsFor({ planFirst: true, ciRepair: false }).map((tool) => tool.name)).toContain("propose_code_plan");
    expect(castorToolsFor({ planFirst: false, ciRepair: true }).map((tool) => tool.name)).toContain("get_ci_run");
    expect(castorToolsFor({ planFirst: false, ciRepair: false }).map((tool) => tool.name)).not.toContain("get_ci_run");
  });
});

describe("déclaration de l'agent", () => {
  it("suit le cahier : id, nom, modèle auto, déclencheur chat, prompt", () => {
    const config = castorAgentConfig(loadCastorConfig({}));
    expect(config).toMatchObject({
      id: "castor",
      name: "Castor",
      model: "auto",
      systemPrompt: "./prompt.md",
      triggers: ["chat"],
      maxIterations: 40,
    });
    expect(config.tools).not.toContain("orqea_api");
    expect(() => readFileSync(join(here, "..", config.systemPrompt), "utf8")).not.toThrow();
  });

  it("les plafonds se règlent par variable d'environnement", () => {
    const config = castorAgentConfig(loadCastorConfig({ CASTOR_MAX_ITERATIONS: "12", CASTOR_CI_REPAIR: "on" }));
    expect(config.maxIterations).toBe(12);
    expect(config.tools).toContain("get_ci_run");
  });
});
