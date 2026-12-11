/**
 * Outils de Castor dans le registre du socle : schémas fermés, sans identité ni jeton, niveaux, et
 * déclaration de l'agent selon la configuration. (Le test de schéma commun du socle,
 * `evals/isolation/schema.test.ts`, couvre aussi ces outils.)
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FORBIDDEN_TOOL_NAMES } from "@pod/core";
import { castor, createDefaultRegistry, jsonSchemaOf, schemaPropertyNames } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { defineCastor } from "../agent.ts";

const here = dirname(fileURLToPath(import.meta.url));
const registry = createDefaultRegistry();

/** Noms de propriétés interdits dans un schéma d'outil : identité, propriétaire, jeton, secret. */
const FORBIDDEN_PROPERTY = /user.?id|owner|token|secret|password|passphrase|api.?key|authorization|credential|cookie|session|scope|github|bearer|jwt/i;

const COMBINATIONS = [
  { planFirst: false, ciRepair: false },
  { planFirst: true, ciRepair: false },
  { planFirst: false, ciRepair: true },
  { planFirst: true, ciRepair: true },
];

const LEVELS: Record<string, string> = {
  get_code_context: "read",
  open_run: "read",
  list_tree: "read",
  read_file: "read",
  search_repo: "read",
  apply_patch: "read",
  finish_run: "read",
  propose_pull_request: "propose",
  propose_code_plan: "propose",
  get_ci_run: "read",
  propose_ci_fix: "propose",
  push_ci_fix: "delegated",
};

describe("outils de Castor dans le registre du socle", () => {
  it("chaque outil de Castor est enregistré par défaut, avec son niveau", () => {
    expect(castor.CASTOR_TOOLS.map((tool) => tool.name).sort()).toEqual(Object.keys(LEVELS).sort());
    for (const [name, level] of Object.entries(LEVELS)) {
      expect(registry.has(name), name).toBe(true);
      expect(registry.get(name)?.level, name).toBe(level);
    }
    // get_task est celui du socle : Castor ne le redéfinit pas.
    expect(castor.CASTOR_TOOLS.some((tool) => tool.name === "get_task")).toBe(false);
    expect(registry.get("get_task")?.level).toBe("read");
  });

  it("seuls les outils qui écrivent dans la copie de travail du run la déclarent", () => {
    const workspace = castor.CASTOR_TOOLS.filter((tool) => tool.workspace === true).map((tool) => tool.name).sort();
    expect(workspace).toEqual(["apply_patch", "finish_run", "open_run", "propose_code_plan"]);
  });

  it.each(castor.CASTOR_TOOLS.map((tool) => [tool.name] as const))("%s : schéma fermé, sans identifiant, jeton, dépôt ni branche", (name) => {
    const schema = jsonSchemaOf(registry.get(name)!);
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    for (const property of schemaPropertyNames(schema)) {
      expect(property).not.toMatch(FORBIDDEN_PROPERTY);
      // Aucune propriété « libre » qui permettrait de viser un autre dépôt, une autre branche ou un autre hôte.
      expect(property).not.toMatch(/repo|branch|url|host|owner|board/i);
    }
    expect(JSON.stringify(schema)).not.toMatch(/jeton|token|identifiant (de l.)?utilisateur|user.?id|mot de passe/i);
  });

  it("orqea_api et les outils hors périmètre ne sont jamais déclarés, quelle que soit la configuration", () => {
    for (const combination of COMBINATIONS) {
      const names = castor.castorToolNames(combination);
      for (const forbidden of FORBIDDEN_TOOL_NAMES) expect(names).not.toContain(forbidden);
      for (const forbidden of castor.CASTOR_FORBIDDEN_TOOLS) expect(names).not.toContain(forbidden);
      for (const name of names) expect(registry.has(name), name).toBe(true);
    }
  });

  it("niveaux : une écriture visible passe par `propose_*` ; la seule écriture sans clic est push_ci_fix (délégation)", () => {
    for (const tool of castor.CASTOR_TOOLS) {
      if (tool.level === "propose") expect(tool.name.startsWith("propose_")).toBe(true);
      else expect(tool.name.startsWith("propose_")).toBe(false);
    }
    expect(castor.CASTOR_TOOLS.filter((tool) => tool.level === "delegated").map((tool) => tool.name)).toEqual([castor.CI_FIX_DELEGATED_TOOL]);
  });

  it("V1 déclare exactement les outils du cahier ; V2 et V3 sont derrière la configuration", () => {
    expect(castor.castorToolNames({ planFirst: false, ciRepair: false })).toEqual([
      "get_task",
      "get_code_context",
      "open_run",
      "list_tree",
      "read_file",
      "search_repo",
      "apply_patch",
      "finish_run",
      "propose_pull_request",
    ]);
    expect(castor.castorToolNames({ planFirst: true, ciRepair: false })).toContain("propose_code_plan");
    expect(castor.castorToolNames({ planFirst: false, ciRepair: true })).toEqual(expect.arrayContaining(["get_ci_run", "propose_ci_fix", "push_ci_fix"]));
    expect(castor.castorToolNames({ planFirst: false, ciRepair: false })).not.toContain("get_ci_run");
  });
});

describe("déclaration de l'agent", () => {
  it("suit le cahier : id, nom, modèle auto, déclencheur chat, prompt", () => {
    const agent = defineCastor(castor.loadCastorConfig({}));
    expect(agent).toMatchObject({
      id: "castor",
      name: "Castor",
      model: "auto",
      recommendedModel: "claude-opus-5-5",
      systemPrompt: "./prompt.md",
      triggers: ["chat"],
      maxIterations: 40,
      limits: { maxDurationMs: 600_000, maxTotalTokens: 800_000 },
    });
    expect(agent.tools).not.toContain("orqea_api");
    expect(() => readFileSync(join(here, "..", agent.systemPrompt), "utf8")).not.toThrow();
  });

  it("les plafonds et les versions se règlent par variable d'environnement", () => {
    const agent = defineCastor(castor.loadCastorConfig({ CASTOR_MAX_ITERATIONS: "12", CASTOR_CI_REPAIR: "on" }));
    expect(agent.maxIterations).toBe(12);
    expect(agent.tools).toContain("get_ci_run");
    expect(agent.triggers).toEqual(["chat", "event"]);
  });

  it("le module par défaut de l'agent est une déclaration du socle", async () => {
    const module = (await import("../agent.ts")) as { default: unknown };
    expect(module.default).toMatchObject({ id: "castor" });
  });
});
