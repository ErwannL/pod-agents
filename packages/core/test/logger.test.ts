import { describe, expect, it } from "vitest";
import { createLogger, createMemoryLogger, scrub } from "../src/index.ts";

describe("journalisation", () => {
  it("écrit une ligne JSON par événement, avec corrélation", () => {
    const log = createMemoryLogger();
    log.child({ correlationId: "c0ffee00-0000-4000-8000-000000000000" }).info("run.end", { tokensIn: 12 });
    const [entry] = log.entries();
    expect(entry).toMatchObject({ level: "info", event: "run.end", correlationId: "c0ffee00-0000-4000-8000-000000000000", tokensIn: 12 });
  });

  it("retire tout champ hors liste (contenu) et n'en garde que le nom", () => {
    const log = createMemoryLogger();
    log.info("tool.call", { tool: "get_task", title: "Plan secret", message: "Bonjour", token: "pod_abc" } as never);
    const line = log.lines[0]!;
    expect(line).not.toContain("Plan secret");
    expect(line).not.toContain("Bonjour");
    expect(line).not.toContain("pod_abc");
    expect(JSON.parse(line)._dropped).toEqual(["title", "message", "token"]);
  });

  it("efface jetons, clés et secrets déclarés même dans un champ admis", () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l), secrets: ["super-secret-de-service-0123456789"] });
    log.warn("x", { reason: "Bearer pod_0123456789abcdef0123 sk-ant-api03-AAAA super-secret-de-service-0123456789 orqea_pat_ABCDEF" });
    expect(lines[0]).not.toMatch(/pod_0123|sk-ant-api03|super-secret|orqea_pat_ABC/);
    expect(scrub("a".repeat(64))).toBe("[redacted]");
    expect(scrub("c0ffee00-0000-4000-8000-000000000000")).toBe("c0ffee00-0000-4000-8000-000000000000");
  });

  it("borne la longueur des chaînes", () => {
    expect(scrub("mot ".repeat(100)).length).toBeLessThanOrEqual(121);
  });
});
