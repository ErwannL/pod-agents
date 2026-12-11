import { HARD_RUN_LIMITS, STANDARD_RUN_LIMITS } from "@pod/core";
import { castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { defineCastor } from "../agent.ts";

const { CASTOR_BOUNDS, CASTOR_DEFAULTS, loadCastorConfig } = castor;

describe("configuration de Castor", () => {
  it("valeurs par défaut : V1 seule, plafonds par défaut", () => {
    const config = loadCastorConfig({});
    expect(config).toMatchObject({
      maxIterations: CASTOR_DEFAULTS.maxIterations,
      runTimeoutMs: CASTOR_DEFAULTS.runTimeoutMs,
      maxTotalTokens: CASTOR_DEFAULTS.maxTotalTokens,
      maxPatchBytes: CASTOR_DEFAULTS.maxPatchBytes,
      planFirst: false,
      ciRepair: false,
      warnings: [],
    });
  });

  it("lit les variables", () => {
    const config = loadCastorConfig({
      CASTOR_MAX_ITERATIONS: "25",
      CASTOR_RUN_TIMEOUT_MS: "120000",
      CASTOR_MAX_TOTAL_TOKENS: "300000",
      CASTOR_PLAN_FIRST: "on",
      CASTOR_CI_REPAIR: "true",
      CASTOR_MAX_PATCH_BYTES: "5000",
    });
    expect(config).toMatchObject({ maxIterations: 25, runTimeoutMs: 120000, maxTotalTokens: 300000, planFirst: true, ciRepair: true, maxPatchBytes: 5000 });
  });

  it("borne les valeurs hors limites et ignore les valeurs invalides, avec un avertissement", () => {
    const config = loadCastorConfig({
      CASTOR_MAX_ITERATIONS: "100000",
      CASTOR_RUN_TIMEOUT_MS: "3600000",
      CASTOR_MAX_TOTAL_TOKENS: "9000000",
      CASTOR_PLAN_FIRST: "peut-être",
      CASTOR_CI_REPAIR: "",
      CASTOR_MAX_PATCH_BYTES: "abc",
    });
    expect(config.maxIterations).toBe(CASTOR_BOUNDS.maxIterations.max);
    // Le jeton `pod` vit 15 min : une exécution ne peut pas durer plus de 14 min.
    expect(config.runTimeoutMs).toBe(CASTOR_BOUNDS.runTimeoutMs.max);
    expect(config.maxTotalTokens).toBe(CASTOR_BOUNDS.maxTotalTokens.max);
    expect(config.planFirst).toBe(false);
    expect(config.ciRepair).toBe(false);
    expect(config.warnings).toHaveLength(5);
    for (const warning of config.warnings) expect(warning).toMatch(/^CASTOR_/);
  });

  it("les bornes restent sous les plafonds durs du socle", () => {
    expect(CASTOR_BOUNDS.maxIterations.max).toBeLessThanOrEqual(HARD_RUN_LIMITS.maxIterations);
    expect(CASTOR_BOUNDS.runTimeoutMs.max).toBeLessThanOrEqual(HARD_RUN_LIMITS.maxDurationMs);
    expect(CASTOR_BOUNDS.maxTotalTokens.max).toBeLessThanOrEqual(HARD_RUN_LIMITS.maxTotalTokens);
  });

  it("au-delà des plafonds standard du socle, la déclaration porte sa justification", () => {
    const agent = defineCastor(loadCastorConfig({}));
    expect(agent.maxIterations).toBeGreaterThan(STANDARD_RUN_LIMITS.maxIterations);
    expect(agent.limits.maxDurationMs).toBeGreaterThan(STANDARD_RUN_LIMITS.maxDurationMs);
    expect(agent.limitsRationale).toMatch(/docs\/agents\/castor\.md/);
    // Sous les plafonds standard, la déclaration reste valable (la justification ne gêne pas).
    const small = defineCastor(loadCastorConfig({ CASTOR_MAX_ITERATIONS: "10", CASTOR_RUN_TIMEOUT_MS: "60000", CASTOR_MAX_TOTAL_TOKENS: "100000" }));
    expect(small).toMatchObject({ maxIterations: 10, limits: { maxDurationMs: 60000, maxTotalTokens: 100000 } });
  });
});
