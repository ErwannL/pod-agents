/**
 * Schémas : aucun outil Maestro n'expose d'identifiant d'utilisateur, d'id de propriétaire ni de
 * jeton ; `orqea_api` n'est ni déclaré par l'agent, ni enregistré, ni appelable.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultRegistry, jsonSchemaOf, maestro } from "@pod/tools";
import { describe, expect, it } from "vitest";
import agent from "../agent.ts";
import { callTool, seedTwoUsers } from "./support/harness.ts";

const registry = createDefaultRegistry();
/** Les outils Maestro tels qu'enregistrés au socle (et donc tels que le modèle les voit). */
const maestroTools = maestro.MAESTRO_TOOLS.map((t) => registry.get(t.name)!);

/** Noms de propriétés interdits dans un schéma d'outil (identité d'exécution, propriétaire, secrets). */
const FORBIDDEN = /(^|_)(user|owner)(_?ids?)?$|^(user|owner|boardOwner)Ids?$|token|password|secret|api_?key|session|e?mail/i;

function propertyNames(schema: unknown, out: string[] = []): string[] {
  if (Array.isArray(schema)) {
    for (const s of schema) propertyNames(s, out);
  } else if (typeof schema === "object" && schema !== null) {
    const o = schema as Record<string, unknown>;
    if (typeof o.properties === "object" && o.properties !== null) out.push(...Object.keys(o.properties));
    for (const v of Object.values(o)) propertyNames(v, out);
  }
  return out;
}

describe("schémas des outils Maestro", () => {
  for (const tool of maestroTools) {
    it(`${tool.name} : aucun identifiant d'utilisateur, de propriétaire ni jeton`, () => {
      const names = propertyNames(jsonSchemaOf(tool));
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((n) => FORBIDDEN.test(n))).toEqual([]);
    });
  }

  it("le motif attrape bien ce qu'il doit attraper", () => {
    for (const bad of ["userId", "user_id", "user_ids", "ownerId", "owner_id", "boardOwnerId", "token", "podToken", "apiKey", "email"]) expect(FORBIDDEN.test(bad), bad).toBe(true);
    for (const ok of ["member_ids", "memberId", "boardId", "cardId", "label_ids", "listId"]) expect(FORBIDDEN.test(ok), ok).toBe(false);
  });

  it("un userId glissé dans les arguments est refusé, pas ignoré", async () => {
    const seed = seedTwoUsers();
    for (const tool of maestroTools) {
      const out = await callTool(seed.fake, seed.tokens.alice, tool.name, { boardId: seed.boardA.board.id, userId: seed.users.bruno.id });
      expect(out.outcome, tool.name).toBe("invalid_input");
      expect(out.content, tool.name).toMatch(/userId/);
    }
    expect(seed.fake.requests).toEqual([]);
  });

  it("orqea_api n'est ni déclaré, ni enregistré, ni présent dans le code de Maestro", () => {
    expect(agent.tools).not.toContain("orqea_api");
    expect(registry.has("orqea_api")).toBe(false);
    const roots = ["../../../packages/tools/src/maestro", ".."].map((p) => fileURLToPath(new URL(p, import.meta.url)));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (f === "node_modules" || f === "test" || f.endsWith(".test.ts")) continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith(".ts")) files.push(p);
      }
    };
    for (const r of roots) walk(r);
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((f) => readFileSync(f, "utf8").includes("orqea_api"));
    expect(offenders).toEqual([]);
  });

  it("aucun outil générique : pas de requête libre ni de chemin fourni par le modèle", () => {
    for (const tool of maestroTools) {
      const names = propertyNames(jsonSchemaOf(tool));
      expect(names.filter((n) => /^(path|url|method|sql|query|endpoint|route)$/i.test(n)), tool.name).toEqual([]);
    }
  });
});
