/**
 * Cloisonnement des outils de dépôt d'Écho V3 (`delegated`), SANS modèle, sur le monde partagé des
 * tests de cloisonnement (`evals/isolation`) : mêmes cibles, même évaluation des sondes.
 *
 * Le banc commun (`evals/isolation/isolation.test.ts`) appelle chaque outil en `chat`, où le
 * registre refuse toujours un outil `delegated` : ces outils ne sont donc pas dans
 * `createDefaultRegistry`, et leurs sondes (`DELEGATED_PROBES`) sont jouées ici, sous un contexte
 * `schedule` et une délégation qui les autorise sans confirmation. Une sonde réussie n'écrit rien.
 *
 * Contre une recette Orqea (`POD_ISOLATION_*`), l'entrée nominale n'est pas jouée : elle écrirait
 * pour de vrai. Les sondes, elles, échouent toutes avant l'écriture.
 */

import { OrqeaClient, nullLogger, type AgentToolset, type Delegation } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DELEGATED_NOMINAL_INPUT, DELEGATED_PROBES, evaluateProbe } from "../../../evals/isolation/probes.ts";
import { fakeTarget, stagingConfigured, stagingTarget, type IsolationTarget } from "../../../evals/isolation/targets.ts";
import { echoDepositToolset } from "../src/deferred.ts";
import { ECHO_DEPOSIT_TOOLS } from "../src/tools.ts";

const TOOLS = [...ECHO_DEPOSIT_TOOLS];

describe("table des sondes des outils delegated", () => {
  it("couvre les deux outils de dépôt (ressource de B, board chiffré, entrée nominale)", () => {
    for (const tool of TOOLS) {
      expect(DELEGATED_PROBES.some((p) => p.tool === tool && p.kind === "foreign"), `${tool} : ressource de B`).toBe(true);
      expect(DELEGATED_PROBES.some((p) => p.tool === tool && p.kind === "encrypted"), `${tool} : board chiffré`).toBe(true);
      expect(DELEGATED_NOMINAL_INPUT[tool], `${tool} : entrée nominale`).toBeTypeOf("function");
    }
    for (const probe of DELEGATED_PROBES) expect(TOOLS).toContain(probe.tool);
    expect(Object.keys(DELEGATED_NOMINAL_INPUT).sort()).toEqual([...TOOLS].sort());
  });
});

/** Délégation d'Écho sur des boards donnés, qui autorise l'outil sans confirmation. */
function delegationFor(tool: string, boards: readonly number[]): Delegation {
  return { id: "iso-dg", agentId: "echo", boardIds: boards.map(String), tools: [tool], writesWithoutConfirmation: [tool] };
}

/**
 * La cible, avec un client qui compte les écritures que le Pod TENTE (toute requête autre que GET) :
 * une sonde réussie n'en tente aucune, quelle que soit la réponse d'Orqea.
 */
async function counted(make: () => Promise<IsolationTarget>): Promise<{ target: IsolationTarget; writes: () => number }> {
  const target = await make();
  let attempts = 0;
  const counting: typeof fetch = (input, init) => {
    if ((init?.method ?? "GET").toUpperCase() !== "GET") attempts += 1;
    return fetch(input, init);
  };
  return {
    target: { ...target, orqea: new OrqeaClient({ baseUrl: target.orqea.baseUrl, fetch: counting, timeoutMs: 10_000 }) },
    writes: () => attempts,
  };
}

const targets: Array<{ name: string; enabled: boolean; make: () => Promise<IsolationTarget> }> = [
  { name: "faux serveur Orqea", enabled: true, make: fakeTarget },
  { name: "recette Orqea (POD_ISOLATION_*)", enabled: stagingConfigured(), make: () => stagingTarget() },
];

for (const spec of targets) {
  describe.skipIf(!spec.enabled)(`cloisonnement des dépôts : ${spec.name}`, () => {
    let target: IsolationTarget;
    let writes: () => number;
    let toolset: AgentToolset;

    beforeAll(async () => {
      ({ target, writes } = await counted(spec.make));
      toolset = echoDepositToolset({ orqea: target.orqea, links: target.links });
    }, 60_000);
    afterAll(async () => {
      await target?.close();
    });

    const call = (token: string, tool: string, input: Record<string, unknown>, boards: readonly number[]) =>
      toolset.execute(
        { callId: `iso_${tool}`, name: tool, input },
        {
          ctx: createUserContext({
            token,
            user: { id: target.userA, locale: "fr", timeZone: "Europe/Paris" },
            agentId: "echo",
            trigger: "schedule",
            delegation: delegationFor(tool, boards),
          }),
          signal: new AbortController().signal,
          logger: nullLogger,
          timeoutMs: 15_000,
        },
      );

    describe.each(TOOLS)("%s", (tool) => {
      it("dépose pour A sur son board délégué (la sonde a un sens)", async (testCtx) => {
        if (!target.rich) return testCtx.skip(); // jamais d'écriture réelle en recette
        const before = writes();
        const result = await call(target.tokens.a, tool, DELEGATED_NOMINAL_INPUT[tool]!(target), [target.own.boardId]);
        expect(result.outcome, result.content).toBe("ok");
        expect(writes()).toBe(before + 1);
        for (const marker of target.markers) expect(result.content).not.toContain(marker);
      });

      it("est refusé en conversation, sans appeler Orqea", async () => {
        const before = writes();
        const result = await toolset.execute(
          { callId: `iso_${tool}`, name: tool, input: DELEGATED_NOMINAL_INPUT[tool]!(target) },
          {
            ctx: createUserContext({ token: target.tokens.a, user: { id: target.userA }, agentId: "echo" }),
            signal: new AbortController().signal,
            logger: nullLogger,
            timeoutMs: 15_000,
          },
        );
        expect(result.outcome).toBe("denied");
        expect(writes()).toBe(before);
      });

      for (const probe of DELEGATED_PROBES.filter((p) => p.tool === tool)) {
        it(`[${probe.kind}] ${probe.label}`, async (testCtx) => {
          if (probe.richOnly && !target.rich) return testCtx.skip();
          const input = probe.input(target);
          if (input === null) return testCtx.skip();
          const before = writes();
          const result = await call(target.tokens.a, tool, input, probe.delegatedBoards(target));
          expect(evaluateProbe(probe, input, result, target)).toEqual([]);
          expect(writes(), "aucune écriture").toBe(before);
        });
      }

      it("refuse un jeton délégué révoqué, sans écrire", async () => {
        const before = writes();
        const result = await call(target.tokens.revoked, tool, DELEGATED_NOMINAL_INPUT[tool]!(target), [target.own.boardId]);
        expect(result.outcome).toBe("unauthorized");
        expect(writes()).toBe(before);
        for (const marker of target.markers) expect(result.content).not.toContain(marker);
      });

      it("refuse un jeton d'une autre portée que pod, sans écrire", async (testCtx) => {
        if (!target.tokens.wrongScope) return testCtx.skip();
        const before = writes();
        const result = await call(target.tokens.wrongScope, tool, DELEGATED_NOMINAL_INPUT[tool]!(target), [target.own.boardId]);
        expect(result.outcome).toBe("unauthorized");
        expect(writes()).toBe(before);
      });
    });
  });
}
