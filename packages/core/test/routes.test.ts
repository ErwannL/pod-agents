// Catalogue des routes Orqea : états, règle `/api/mcp` du cahier, route d'identité confirmée par `GET /api`.

import { describe, expect, it } from "vitest";
import { ORQEA_ROUTES, TOOL_ROUTE_KEYS, WORKSPACE_ROUTE_KEYS, type OrqeaRoute, type OrqeaRouteKey, type OrqeaRouteStatus } from "../src/index.ts";

const STATUSES: readonly OrqeaRouteStatus[] = ["confirmée par GET /api", "à confirmer contre workRoutes.js", "à créer dans Orqea"];
const keys = Object.keys(ORQEA_ROUTES) as OrqeaRouteKey[];

describe("catalogue des routes Orqea", () => {
  it.each(keys)("%s : état connu et note renseignée", (key) => {
    const r = ORQEA_ROUTES[key];
    expect(STATUSES).toContain(r.status);
    expect(r.note.trim().length).toBeGreaterThan(20);
    expect(r.path.startsWith("/api/")).toBe(true);
  });

  it("les outils ne lisent que des routes GET de travail partagées sous /api/mcp (règle du cahier)", () => {
    expect(TOOL_ROUTE_KEYS.length).toBeGreaterThan(0);
    for (const key of TOOL_ROUTE_KEYS) {
      expect(ORQEA_ROUTES[key].method).toBe("GET");
      expect(ORQEA_ROUTES[key].path.startsWith("/api/mcp/")).toBe(true);
    }
  });

  it("une route /api/mcp n'est jamais « confirmée par GET /api » (GET /api ne les liste pas)", () => {
    for (const key of keys) {
      if (ORQEA_ROUTES[key].path.startsWith("/api/mcp/")) expect(ORQEA_ROUTES[key].status).not.toBe("confirmée par GET /api");
    }
  });

  it("l'identité se lit sur GET /api/user/me, confirmée par GET /api", () => {
    expect(ORQEA_ROUTES.me).toMatchObject({ method: "GET", path: "/api/user/me", status: "confirmée par GET /api", tool: false });
  });

  it("les routes de service (exécuteur différé) ne sont ni lisibles par un outil ni inscriptibles sans clic", () => {
    const service = keys.filter((k) => (ORQEA_ROUTES[k] as OrqeaRoute).service === true);
    expect(service.sort()).toEqual(["redeemDelegation", "stopDelegation"]);
    for (const key of service) {
      const r = ORQEA_ROUTES[key] as OrqeaRoute;
      expect(r).toMatchObject({ method: "POST", tool: false });
      expect(r.delegatedWrite).toBeUndefined();
      expect(r.path.startsWith("/api/pod/")).toBe(true);
    }
  });

  it("aucune route d'écriture n'est lisible par un outil", () => {
    for (const key of keys) {
      if (ORQEA_ROUTES[key].method !== "GET") expect(ORQEA_ROUTES[key].tool).toBe(false);
    }
  });
});

describe("routes de la copie de travail d'un run (workspaceWrite)", () => {
  it("sont des POST, jamais lisibles par un outil, jamais écritures déléguées", () => {
    expect(WORKSPACE_ROUTE_KEYS.length).toBeGreaterThan(0);
    for (const key of WORKSPACE_ROUTE_KEYS) {
      const r: OrqeaRoute = ORQEA_ROUTES[key];
      expect(r.method).toBe("POST");
      expect(r.tool).toBe(false);
      expect(r.delegatedWrite).toBeUndefined();
    }
  });

  it("une écriture déléguée est un POST qui n'est ni lisible ni dans la copie de travail", () => {
    for (const key of keys) {
      const r: OrqeaRoute = ORQEA_ROUTES[key];
      if (r.delegatedWrite !== true) continue;
      expect(r.method).toBe("POST");
      expect(r.tool).toBe(false);
      expect(r.workspaceWrite).toBeUndefined();
    }
  });
});
