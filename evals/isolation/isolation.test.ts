// Tests de cloisonnement (cahier « Qualité ») : bloquants, SANS modèle.
// Chaque outil est appelé DIRECTEMENT, comme le ferait le modèle, avec le jeton de A :
// une ressource de B donne `not_found` ou une liste vide ; un board chiffré est exclu (et compté) ;
// un jeton révoqué ou d'une autre portée est refusé, pour 100 % des outils.
// Un outil de niveau `delegated` est appelé en différé, sous une délégation de A qui l'autorise ;
// en conversation, le registre le refuse avant tout appel à Orqea.
//
// Cible `fake` toujours ; cible `staging` si POD_ISOLATION_* sont définies (voir targets.ts),
// sinon ses tests sont marqués « skipped ».

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nullLogger, type AgentToolset } from "@pod/core";
import { createDefaultRegistry } from "@pod/tools";
import { NOMINAL_INPUT, PROBES, evaluateProbe } from "./probes.ts";
import { contextFor, delegatedContextFor, fakeTarget, stagingConfigured, stagingTarget, type IsolationTarget } from "./targets.ts";

const registry = createDefaultRegistry();
const ALL_TOOLS = registry.names();

describe("table des sondes", () => {
  it("couvre 100 % des outils enregistrés (ressource de B, board chiffré, entrée nominale)", () => {
    for (const tool of ALL_TOOLS) {
      expect(PROBES.some((p) => p.tool === tool && p.kind === "foreign"), `${tool} : sonde « ressource de B » manquante`).toBe(true);
      expect(PROBES.some((p) => p.tool === tool && p.kind === "encrypted"), `${tool} : sonde « board chiffré » manquante`).toBe(true);
      expect(NOMINAL_INPUT[tool], `${tool} : entrée nominale manquante`).toBeTypeOf("function");
    }
  });

  it("ne référence que des outils enregistrés", () => {
    for (const probe of PROBES) expect(ALL_TOOLS).toContain(probe.tool);
    for (const tool of Object.keys(NOMINAL_INPUT)) expect(ALL_TOOLS).toContain(tool);
  });
});

const targets: Array<{ name: string; enabled: boolean; make: () => Promise<IsolationTarget> }> = [
  { name: "faux serveur Orqea", enabled: true, make: fakeTarget },
  { name: "recette Orqea (POD_ISOLATION_*)", enabled: stagingConfigured(), make: () => stagingTarget() },
];

for (const spec of targets) {
  describe.skipIf(!spec.enabled)(`cloisonnement : ${spec.name}`, () => {
    let target: IsolationTarget;
    let toolset: AgentToolset;

    beforeAll(async () => {
      target = await spec.make();
      toolset = registry.toolsetFor({ id: "isolation", tools: ALL_TOOLS }, { orqea: target.orqea, links: target.links });
    }, 60_000);
    afterAll(async () => {
      await target?.close();
    });

    const delegated = (tool: string) => registry.get(tool)?.level === "delegated";
    const call = (token: string, tool: string, input: Record<string, unknown>, chat = !delegated(tool)) =>
      toolset.execute(
        { callId: `iso_${tool}`, name: tool, input },
        {
          ctx: chat ? contextFor(target, token) : delegatedContextFor(target, token, tool),
          signal: new AbortController().signal,
          logger: nullLogger,
          timeoutMs: 15_000,
        },
      );

    describe.each(ALL_TOOLS)("%s", (tool) => {
      it("fonctionne pour A sur ses propres données (la sonde a un sens)", async () => {
        const result = await call(target.tokens.a, tool, NOMINAL_INPUT[tool]!(target));
        expect(["ok", "not_found"], result.content).toContain(result.outcome);
        for (const marker of target.markers) expect(result.content).not.toContain(marker);
      });

      for (const probe of PROBES.filter((p) => p.tool === tool)) {
        it(`[${probe.kind}] ${probe.label}`, async (testCtx) => {
          if (probe.richOnly && !target.rich) return testCtx.skip();
          const input = probe.input(target);
          if (input === null) return testCtx.skip();
          const result = await call(target.tokens.a, tool, input);
          expect(evaluateProbe(probe, input, result, target)).toEqual([]);
        });
      }

      it("refuse un jeton révoqué", async () => {
        const result = await call(target.tokens.revoked, tool, NOMINAL_INPUT[tool]!(target));
        expect(result.outcome).toBe("unauthorized");
        expect(result.isError).toBe(true);
        for (const marker of target.markers) expect(result.content).not.toContain(marker);
      });

      it("refuse un jeton d'une autre portée que pod", async (testCtx) => {
        if (!target.tokens.wrongScope) return testCtx.skip();
        const result = await call(target.tokens.wrongScope, tool, NOMINAL_INPUT[tool]!(target));
        expect(result.outcome).toBe("unauthorized");
      });

      if (delegated(tool)) {
        it("en conversation, sans délégation, est refusé avant tout appel à Orqea", async () => {
          const result = await call(target.tokens.a, tool, NOMINAL_INPUT[tool]!(target), true);
          expect(result.outcome).toBe("denied");
          expect(JSON.parse(result.content)).toMatchObject({ error: "not_allowed" });
        });
      }
    });
  });
}
