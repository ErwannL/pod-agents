// Tests de cloisonnement (cahier « Qualité ») : bloquants, SANS modèle.
// Chaque outil est appelé DIRECTEMENT, comme le ferait le modèle, avec le jeton de A :
// une ressource de B donne `not_found` ou une liste vide ; un board chiffré est exclu (et compté) ;
// un jeton révoqué ou d'une autre portée est refusé, pour 100 % des outils.
//
// Deux modes, selon le niveau de l'outil :
// - lecture et proposition : appelés en `chat` ; plus un cas sous délégation (cible hors des boards
//   délégués : introuvable) ;
// - `delegated` (écriture sans clic, toujours refusée en `chat`) : joués sous une délégation, en
//   déclencheur `event`, avec les cas de `delegated.ts` (délégation d'un autre utilisateur, board hors
//   délégation, délégation révoquée, board chiffré…) et sans aucune écriture tentée hors du cas nominal.
//
// Cible `fake` toujours ; cible `staging` si POD_ISOLATION_* sont définies (voir targets.ts),
// sinon ses tests sont marqués « skipped ».

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentToolset } from "@pod/core";
import { createDefaultRegistry } from "@pod/tools";
import { caseEnv, countingClient, delegatedCases, deferredReadCases, type CountingClient, type IsolationCase } from "./delegated.ts";
import { NOMINAL_INPUT, PROBES, evaluateProbe } from "./probes.ts";
import { fakeTarget, stagingConfigured, stagingTarget, type IsolationTarget } from "./targets.ts";

const registry = createDefaultRegistry();
const ALL_TOOLS = registry.names();
const DELEGATED_TOOLS = ALL_TOOLS.filter((t) => registry.get(t)!.level === "delegated");
const DIRECT_TOOLS = ALL_TOOLS.filter((t) => !DELEGATED_TOOLS.includes(t));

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

  it("`delegatedBoards` ne sert qu'aux sondes d'outils delegated", () => {
    for (const probe of PROBES.filter((p) => p.delegatedBoards)) expect(DELEGATED_TOOLS, probe.label).toContain(probe.tool);
  });
});

const targets: Array<{ name: string; enabled: boolean; make: () => Promise<IsolationTarget> }> = [
  { name: "faux serveur Orqea", enabled: true, make: fakeTarget },
  { name: "recette Orqea (POD_ISOLATION_*)", enabled: stagingConfigured(), make: () => stagingTarget() },
];

for (const spec of targets) {
  describe.skipIf(!spec.enabled)(`cloisonnement : ${spec.name}`, () => {
    let target: IsolationTarget;
    let client: CountingClient;
    let toolset: AgentToolset;

    beforeAll(async () => {
      target = await spec.make();
      client = countingClient(target);
      toolset = registry.toolsetFor({ id: "isolation", tools: ALL_TOOLS }, { orqea: client.orqea, links: target.links });
    }, 60_000);
    afterAll(async () => {
      await target?.close();
    });

    const call = (token: string, tool: string, input: Record<string, unknown>) =>
      caseEnv(target, client, toolset, tool).call({ token, userId: target.userA, input, trigger: "chat" });

    const play = (tool: string, c: IsolationCase) =>
      it(c.label, async (testCtx) => {
        if (c.richOnly && !target.rich) return testCtx.skip();
        const failures = await c.run(caseEnv(target, client, toolset, tool));
        if (failures === null) return testCtx.skip();
        expect(failures).toEqual([]);
      });

    describe.each(DIRECT_TOOLS)("%s", (tool) => {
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

      for (const c of deferredReadCases(NOMINAL_INPUT[tool]!)) play(tool, c);
    });

    if (DELEGATED_TOOLS.length > 0) {
      describe.each(DELEGATED_TOOLS)("%s (delegated, sous délégation)", (tool) => {
        for (const c of delegatedCases(tool, NOMINAL_INPUT[tool]!, PROBES.filter((p) => p.tool === tool))) play(tool, c);
      });
    }
  });
}
