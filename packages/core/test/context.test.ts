import { describe, expect, it } from "vitest";
import { isUserContext } from "../src/index.ts";
import { tokenOf } from "../src/context.ts";
import { createUserContext } from "../src/gateway.ts";
import { ctx } from "./helpers.ts";

describe("UserContext", () => {
  it("est immuable, en profondeur", () => {
    const c = ctx({ delegation: null });
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.user)).toBe(true);
    expect(() => {
      (c.user as { id: string }).id = "202";
    }).toThrow(TypeError);
    expect(c.user.id).toBe("101");
  });

  it("ne porte pas le jeton comme propriété (ni sérialisé, ni énuméré)", () => {
    const c = ctx();
    expect(JSON.stringify(c)).not.toContain("pod_test_token");
    expect(Object.keys(c)).not.toContain("token");
    expect(tokenOf(c)).toBe("pod_test_token_0123456789");
    expect(isUserContext(c)).toBe(true);
  });

  it("refuse un objet qui imite un contexte (aucun jeton attaché)", () => {
    const fake = JSON.parse(JSON.stringify(ctx()));
    expect(isUserContext(fake)).toBe(false);
    expect(() => tokenOf(fake)).toThrow();
  });

  it("valide jeton, identifiant et déclencheur", () => {
    expect(() => ctx({ token: "court" })).toThrow();
    expect(() => ctx({ token: "avec espace 0123456" })).toThrow();
    expect(() => ctx({ user: { id: "1; DROP" } })).toThrow();
    expect(() => ctx({ trigger: "cron" as never })).toThrow();
  });

  it("exige une délégation pour un déclencheur différé (SEC-14), pour le bon agent", () => {
    expect(() => ctx({ trigger: "schedule" })).toThrow(/SEC-14/);
    const delegation = { id: "d1", agentId: "autre", boardIds: [], tools: [], writesWithoutConfirmation: [] };
    expect(() => ctx({ trigger: "schedule", delegation })).toThrow(/délégation/);
    const ok = ctx({ trigger: "schedule", delegation: { ...delegation, agentId: "test" } });
    expect(ok.delegation?.id).toBe("d1");
  });

  it("porte, gelés, le dépôt et le motif de branches facultatifs d'une délégation", () => {
    const base = { id: "d1", agentId: "test", boardIds: ["5"], tools: ["push_x"], writesWithoutConfirmation: ["push_x"] };
    const sans = ctx({ trigger: "event", delegation: base });
    expect(sans.delegation).toEqual(base);
    expect(sans.delegation?.repo).toBeUndefined();
    const avec = ctx({ trigger: "event", delegation: { ...base, repo: "acme/shop", branchPattern: "agent/*" } });
    expect(avec.delegation?.repo).toBe("acme/shop");
    expect(avec.delegation?.branchPattern).toBe("agent/*");
    expect(Object.isFrozen(avec.delegation)).toBe(true);
    expect(() => {
      (avec.delegation as { repo: string }).repo = "autre/depot";
    }).toThrow(TypeError);
  });

  it("normalise langue et fuseau, et crée un identifiant de corrélation", () => {
    const c = createUserContext({ token: "pod_test_token_0123456789", user: { id: "7", locale: "en-GB" }, agentId: "test" });
    expect(c.user.locale).toBe("en");
    expect(c.user.timeZone).toBe("Europe/Paris");
    expect(c.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
