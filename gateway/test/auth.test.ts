import { describe, expect, it } from "vitest";
import { parseIdentity } from "../src/auth.ts";

describe("parseIdentity (GET /api/user/me)", () => {
  it("lit une identité à plat ou sous `user`, sans jamais garder une adresse e-mail comme nom", () => {
    expect(parseIdentity({ id: 7, username: "alice", locale: "fr", timezone: "Europe/Paris", plan: "pro" })).toEqual({
      id: "7",
      name: "alice",
      locale: "fr",
      timeZone: "Europe/Paris",
      plan: "pro",
    });
    expect(parseIdentity({ user: { id: "8", username: "bob@example.test", email: "bob@example.test" } })).toMatchObject({ id: "8", name: null });
  });

  it("prend la langue et le fuseau dans `preferences` quand ils n'y sont pas à plat", () => {
    expect(parseIdentity({ id: 9, username: "carol", preferences: { language: "es", timeZone: "America/Montreal" } })).toMatchObject({
      locale: "es",
      timeZone: "America/Montreal",
    });
  });

  it("refuse une réponse sans identifiant sain", () => {
    expect(parseIdentity({ username: "x" })).toBeNull();
    expect(parseIdentity({ id: "../1" })).toBeNull();
    expect(parseIdentity(null)).toBeNull();
  });
});
