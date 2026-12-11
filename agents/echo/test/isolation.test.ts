/**
 * Cloisonnement des outils de proposition d'Écho (V2), SANS modèle, sur le monde partagé des tests
 * de cloisonnement (`evals/isolation`) : mêmes cibles, mêmes sondes, même évaluation.
 *
 * Ces outils ne sont pas encore dans `createDefaultRegistry` (voir src/tools.ts), donc pas dans
 * `evals/isolation/isolation.test.ts` : leurs sondes (`PROPOSAL_PROBES`) sont jouées ici. Une
 * sonde réussie ne produit, en plus, aucune proposition.
 */

import { nullLogger, type AgentToolset } from "@pod/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROPOSAL_NOMINAL_INPUT, PROPOSAL_PROBES, evaluateProbe } from "../../../evals/isolation/probes.ts";
import {
  contextFor,
  fakeTarget,
  stagingConfigured,
  stagingTarget,
  type IsolationTarget,
} from "../../../evals/isolation/targets.ts";
import { ECHO_PROPOSAL_TOOLS, proposalRegistry } from "../src/tools.ts";

// Le contexte des tests de cloisonnement est celui de l'agent « isolation » : la proposition doit le porter.
const registry = proposalRegistry("isolation");
const TOOLS = registry.names();

describe("table des sondes de proposition", () => {
  it("couvre les trois outils `propose_*` (ressource de B, board chiffré, entrée nominale)", () => {
    expect(TOOLS).toEqual([...ECHO_PROPOSAL_TOOLS]);
    for (const tool of TOOLS) {
      expect(PROPOSAL_PROBES.some((p) => p.tool === tool && p.kind === "foreign"), `${tool} : ressource de B`).toBe(true);
      expect(PROPOSAL_PROBES.some((p) => p.tool === tool && p.kind === "encrypted"), `${tool} : board chiffré`).toBe(true);
      expect(PROPOSAL_NOMINAL_INPUT[tool], `${tool} : entrée nominale`).toBeTypeOf("function");
    }
    for (const probe of PROPOSAL_PROBES) expect(TOOLS).toContain(probe.tool);
  });
});

const targets: Array<{ name: string; enabled: boolean; make: () => Promise<IsolationTarget> }> = [
  { name: "faux serveur Orqea", enabled: true, make: fakeTarget },
  { name: "recette Orqea (POD_ISOLATION_*)", enabled: stagingConfigured(), make: () => stagingTarget() },
];

for (const spec of targets) {
  describe.skipIf(!spec.enabled)(`cloisonnement des propositions : ${spec.name}`, () => {
    let target: IsolationTarget;
    let toolset: AgentToolset;

    beforeAll(async () => {
      target = await spec.make();
      toolset = registry.toolsetFor({ id: "isolation", tools: TOOLS }, { orqea: target.orqea, links: target.links });
    }, 60_000);
    afterAll(async () => {
      await target?.close();
    });

    const call = (token: string, tool: string, input: Record<string, unknown>) =>
      toolset.execute(
        { callId: `iso_${tool}`, name: tool, input },
        { ctx: contextFor(target, token), signal: new AbortController().signal, logger: nullLogger, timeoutMs: 15_000 },
      );

    describe.each(TOOLS)("%s", (tool) => {
      it("propose pour A sur ses propres données (la sonde a un sens)", async () => {
        const result = await call(target.tokens.a, tool, PROPOSAL_NOMINAL_INPUT[tool]!(target));
        expect(["ok", "not_found"], result.content).toContain(result.outcome);
        if (target.rich) {
          expect(result.outcome, result.content).toBe("ok");
          expect(result.proposal).toMatchObject({ agentId: "isolation", tool });
        }
        for (const marker of target.markers) {
          expect(result.content).not.toContain(marker);
          expect(JSON.stringify(result.proposal ?? null)).not.toContain(marker);
        }
      });

      for (const probe of PROPOSAL_PROBES.filter((p) => p.tool === tool)) {
        it(`[${probe.kind}] ${probe.label}`, async (testCtx) => {
          if (probe.richOnly && !target.rich) return testCtx.skip();
          const input = probe.input(target);
          if (input === null) return testCtx.skip();
          const result = await call(target.tokens.a, tool, input);
          expect(evaluateProbe(probe, input, result, target)).toEqual([]);
          expect(result.proposal).toBeUndefined();
        });
      }

      it("refuse un jeton révoqué", async () => {
        const result = await call(target.tokens.revoked, tool, PROPOSAL_NOMINAL_INPUT[tool]!(target));
        expect(result.outcome).toBe("unauthorized");
        expect(result.proposal).toBeUndefined();
        for (const marker of target.markers) expect(result.content).not.toContain(marker);
      });

      it("refuse un jeton d'une autre portée que pod", async (testCtx) => {
        if (!target.tokens.wrongScope) return testCtx.skip();
        const result = await call(target.tokens.wrongScope, tool, PROPOSAL_NOMINAL_INPUT[tool]!(target));
        expect(result.outcome).toBe("unauthorized");
        expect(result.proposal).toBeUndefined();
      });
    });
  });
}
