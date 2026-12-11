/**
 * La passerelle accepte Maestro : même contrôle qu'au démarrage (`gateway/src/main.ts` :
 * `createDefaultRegistry()`, `loadAllAgents()`, `registry.assertKnown` pour chaque agent), puis le
 * jeu d'outils de chaque agent tel que `createApp` le construit.
 */
import { loadAllAgents } from "@pod/agents";
import { OrqeaClient, createLinkPolicy } from "@pod/core";
import { createDefaultRegistry } from "@pod/tools";
import { describe, expect, it } from "vitest";

describe("démarrage de la passerelle avec Maestro", () => {
  it("chaque agent du catalogue ne déclare que des outils du registre par défaut", async () => {
    const registry = createDefaultRegistry();
    const agents = await loadAllAgents();
    expect(agents.map((a) => a.id)).toContain("maestro");
    for (const agent of agents) expect(() => registry.assertKnown(agent.id, agent.tools), agent.id).not.toThrow();
  });

  it("le jeu d'outils de Maestro expose exactement ses dix outils, avec leur schéma", async () => {
    const registry = createDefaultRegistry();
    const maestro = (await loadAllAgents()).find((a) => a.id === "maestro")!;
    const toolset = registry.toolsetFor(maestro, {
      orqea: new OrqeaClient({ baseUrl: "http://orqea.invalid" }),
      links: createLinkPolicy({ publicOrigin: "https://orqea.test" }),
    });
    expect(toolset.specs.map((s) => s.name)).toEqual([...maestro.tools]);
    expect(toolset.specs).toHaveLength(10);
    for (const spec of toolset.specs) expect(spec.inputSchema, spec.name).toMatchObject({ type: "object", additionalProperties: false });
    expect(toolset.activityLabel("propose_plan", "fr")).not.toBe("consulte Orqea…");
  });
});
