import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prompt = readFileSync(join(here, "..", "prompt.md"), "utf8");
const cahier = readFileSync(join(here, "..", "..", "..", "docs", "agents", "castor.md"), "utf8");

describe("prompt système de Castor", () => {
  it("reprend mot pour mot les quatre règles du cahier", () => {
    const block = /## Comportement et prompt système[\s\S]*?```markdown\n([\s\S]*?)```/.exec(cahier)?.[1] ?? "";
    const rules = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "));
    expect(rules).toHaveLength(4);
    for (const rule of rules) expect(prompt).toContain(rule);
  });

  it("rappelle les gardes-fous propres à Castor", () => {
    expect(prompt).toMatch(/agent\/card-/);
    expect(prompt).toMatch(/ne fait que \*\*proposer\*\*/);
    expect(prompt).toMatch(/Ne prétends jamais qu'ils passent/);
    expect(prompt).toMatch(/vouvoyant/);
  });

  it("ne contient ni jeton, ni identifiant d'utilisateur", () => {
    expect(prompt).not.toMatch(/gh[pousr]_|github_pat_|sk-ant-|userId|boardOwnerId/);
  });
});
