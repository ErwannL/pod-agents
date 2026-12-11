import { describe, expect, it } from "vitest";
import { createLinkPolicy, createStreamSanitizer, sanitizeModelText, shapeToolResult } from "../src/index.ts";
import { links } from "./helpers.ts";

describe("résultats d'outils", () => {
  it("coupe une liste à 50 éléments et le dit au modèle", () => {
    const shaped = shapeToolResult({ tasks: Array.from({ length: 120 }, (_, i) => ({ id: i })) });
    const data = JSON.parse(shaped.json);
    expect(data.tasks).toHaveLength(50);
    expect(shaped.truncated).toBe(true);
    expect(shaped.json).toContain("_truncated");
    expect(shaped.json).toContain("120");
  });

  it("borne les chaînes longues et la taille totale", () => {
    const shaped = shapeToolResult({ description: "x".repeat(10_000) });
    expect(JSON.parse(shaped.json).description.length).toBeLessThan(4_100);
    const big = shapeToolResult({ items: Array.from({ length: 50 }, () => "y".repeat(3_000)) }, { maxItems: 50, maxStringLength: 4_000, maxResultBytes: 20_000 });
    expect(Buffer.byteLength(big.json)).toBeLessThanOrEqual(20_000);
    expect(big.truncated).toBe(true);
  });

  it("laisse intact un petit résultat", () => {
    const shaped = shapeToolResult({ boards: [{ id: 1, title: "Alpha" }] });
    expect(shaped).toEqual({ json: '{"boards":[{"id":1,"title":"Alpha"}]}', truncated: false, items: 1 });
  });
});

describe("SEC-10 : sortie du modèle", () => {
  it("garde les liens Orqea, rend les autres en texte brut, retire les images", () => {
    const out = sanitizeModelText(
      "[Carte](https://orqea.test/boards/1?card=2) [x](https://evil.example/a) ![img](https://evil.example/p.png) <img src=x> https://evil.example/b <https://evil.example/c>",
      links,
    );
    expect(out).toContain("[Carte](https://orqea.test/boards/1?card=2)");
    expect(out).not.toMatch(/\]\(https:\/\/evil/);
    expect(out).not.toContain("<img");
    expect(out).not.toContain("![");
    expect(out).toContain("`https://evil.example/b`");
  });

  it("refuse un lien qui imite le domaine d'Orqea", () => {
    const out = sanitizeModelText("[ok](https://orqea.test.evil.example/x) [js](javascript:alert(1))", links);
    expect(out).not.toContain("](https://orqea.test.evil");
    expect(out).not.toContain("](javascript:");
  });

  it("filtre en flux, même quand un lien est coupé entre deux fragments", () => {
    const text = "Voici [un lien](https://evil.example/path?x=1) et ![i](https://evil.example/i.png) puis [carte](https://orqea.test/boards/3?card=9).";
    for (const size of [1, 3, 7, 16]) {
      const s = createStreamSanitizer(links);
      let out = "";
      for (let i = 0; i < text.length; i += size) out += s.push(text.slice(i, i + size));
      out += s.flush();
      expect(out, `fragments de ${size}`).toBe(sanitizeModelText(text, links));
    }
  });

  it("admet les hôtes supplémentaires déclarés", () => {
    const policy = createLinkPolicy({ publicOrigin: "https://orqea.test", extraAllowedHosts: ["docs.orqea.test"] });
    expect(policy.isAllowed("https://docs.orqea.test/aide")).toBe(true);
    expect(policy.isAllowed("http://evil.example")).toBe(false);
    expect(policy.cardUrl(3, 9)).toBe("https://orqea.test/boards/3?card=9");
  });
});
