import { describe, expect, it } from "vitest";
import { CASTOR_BOUNDS, CASTOR_DEFAULTS, loadCastorConfig } from "../config.js";

describe("configuration de Castor", () => {
  it("valeurs par défaut : V1 seule, plafonds par défaut", () => {
    const config = loadCastorConfig({});
    expect(config.maxIterations).toBe(CASTOR_DEFAULTS.maxIterations);
    expect(config.runTimeoutMs).toBe(CASTOR_DEFAULTS.runTimeoutMs);
    expect(config.tools.planFirst).toBe(false);
    expect(config.tools.ciRepair).toBe(false);
    expect(config.warnings).toEqual([]);
  });

  it("lit les variables", () => {
    const config = loadCastorConfig({
      CASTOR_MAX_ITERATIONS: "25",
      CASTOR_RUN_TIMEOUT_MS: "120000",
      CASTOR_PLAN_FIRST: "on",
      CASTOR_CI_REPAIR: "true",
      CASTOR_MAX_PATCH_BYTES: "5000",
    });
    expect(config).toMatchObject({ maxIterations: 25, runTimeoutMs: 120000 });
    expect(config.tools).toMatchObject({ planFirst: true, ciRepair: true, maxPatchBytes: 5000 });
  });

  it("borne les valeurs hors limites et ignore les valeurs invalides, avec un avertissement", () => {
    const config = loadCastorConfig({
      CASTOR_MAX_ITERATIONS: "100000",
      CASTOR_RUN_TIMEOUT_MS: "3600000",
      CASTOR_PLAN_FIRST: "peut-être",
      CASTOR_CI_REPAIR: "",
      CASTOR_MAX_PATCH_BYTES: "abc",
    });
    expect(config.maxIterations).toBe(CASTOR_BOUNDS.maxIterations.max);
    // Le jeton `pod` vit 15 min : un run ne peut pas durer plus de 14 min.
    expect(config.runTimeoutMs).toBe(CASTOR_BOUNDS.runTimeoutMs.max);
    expect(config.tools.planFirst).toBe(false);
    expect(config.tools.ciRepair).toBe(false);
    expect(config.warnings).toHaveLength(4);
    for (const warning of config.warnings) expect(warning).toMatch(/^CASTOR_/);
  });
});
