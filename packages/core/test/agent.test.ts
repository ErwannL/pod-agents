import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_DAILY_LIMIT, ConfigError, allToolsOf, defineAgent, loadAgent, loadAgentsFromDirectory, toolsFor } from "../src/index.ts";

const base = { id: "kea", name: "Kéa", model: "auto", systemPrompt: "Prompt.", tools: ["list_boards"], triggers: ["chat"] } as const;

describe("defineAgent", () => {
  it("applique les valeurs par défaut du cahier (8 itérations, effort medium)", () => {
    const a = defineAgent({ ...base });
    expect(a.maxIterations).toBe(8);
    expect(a.effort).toBe("medium");
    expect(a.dailyLimit).toBe(DEFAULT_DAILY_LIMIT);
    expect(a.limits.maxIterations).toBe(8);
    expect(Object.isFrozen(a)).toBe(true);
  });

  it.each([
    ["id avec majuscule", { id: "Kea" }],
    ["id accentué", { id: "kéa" }],
    ["orqea_api", { tools: ["orqea_api"] }],
    ["outil générique", { tools: ["http_request"] }],
    ["outil en double", { tools: ["list_boards", "list_boards"] }],
    ["nom d'outil hors snake_case", { tools: ["listBoards"] }],
    ["déclencheur inconnu", { triggers: ["cron"] }],
    ["aucun déclencheur", { triggers: [] }],
    ["itérations hors bornes", { maxIterations: 50 }],
    ["itérations au-delà du plafond absolu, même justifiées", { maxIterations: 51, limitsRationale: "cahier" }],
    ["dérogation sans justification", { maxIterations: 40 }],
    ["durée sans justification", { limits: { maxDurationMs: 600_000 } }],
    ["durée au-delà du plafond absolu", { limits: { maxDurationMs: 16 * 60_000 }, limitsRationale: "cahier" }],
    ["plafond négatif", { limits: { maxTotalTokens: -1 } }],
    ["outils d'un déclencheur que l'agent n'a pas", { toolsByTrigger: { schedule: ["list_boards"] } }],
    ["outils par déclencheur pour chat", { toolsByTrigger: { chat: ["list_boards"] } }],
    ["outils par déclencheur vides", { triggers: ["chat", "event"], toolsByTrigger: { event: [] } }],
    ["outil interdit pour un déclencheur", { triggers: ["chat", "event"], toolsByTrigger: { event: ["orqea_api"] } }],
    ["runDeferred sans déclencheur différé", { runDeferred: async () => ({ status: "completed" }) }],
    ["runDeferred qui n'est pas une fonction", { triggers: ["chat", "schedule"], runDeferred: "oui" }],
  ])("refuse : %s", (_label, override) => {
    expect(() => defineAgent({ ...base, ...(override as object) } as never)).toThrow();
  });

  it("admet une dérogation justifiée sous les plafonds absolus (SEC-16)", () => {
    const a = defineAgent({
      ...base,
      maxIterations: 40,
      limits: { maxDurationMs: 600_000 },
      limitsRationale: "docs/agents/castor.md : plafonds de l'agent de code",
    });
    expect(a.maxIterations).toBe(40);
    expect(a.limits.maxDurationMs).toBe(600_000);
  });
});

describe("outils par déclencheur et exécution différée", () => {
  it("toolsByTrigger remplace `tools` pour ce déclencheur seulement ; la conversation garde `tools`", () => {
    const a = defineAgent({
      ...base,
      tools: ["list_boards", "get_task"],
      triggers: ["chat", "schedule"],
      toolsByTrigger: { schedule: ["collect_activity", "deposit_report_card"] },
      runDeferred: async () => ({ status: "completed" }),
    });
    expect(toolsFor(a, "chat")).toEqual(["list_boards", "get_task"]);
    expect(toolsFor(a, "schedule")).toEqual(["collect_activity", "deposit_report_card"]);
    expect(toolsFor(a, "event")).toEqual(["list_boards", "get_task"]);
    expect(allToolsOf(a)).toEqual(["list_boards", "get_task", "collect_activity", "deposit_report_card"]);
    expect(Object.isFrozen(a.toolsByTrigger)).toBe(true);
    expect(typeof a.runDeferred).toBe("function");
  });

  it("sans toolsByTrigger, un déclencheur différé voit les outils de la conversation", () => {
    const a = defineAgent({ ...base, triggers: ["chat", "event"] });
    expect(a.toolsByTrigger).toBeUndefined();
    expect(toolsFor(a, "event")).toEqual(["list_boards"]);
    expect(allToolsOf(a)).toEqual(["list_boards"]);
  });
});

describe("chargement", () => {
  it("lit le prompt dans le dossier de l'agent, jamais au-dehors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pod-agent-"));
    await writeFile(join(dir, "prompt.md"), "# Prompt\nBonjour.");
    const loaded = await loadAgent(defineAgent({ ...base, systemPrompt: "./prompt.md" }), dir);
    expect(loaded.systemPromptText).toContain("Bonjour.");
    await expect(loadAgent(defineAgent({ ...base, systemPrompt: "../secret.md" }), dir)).rejects.toThrow(ConfigError);
  });

  it("charge un dossier d'agents et vérifie que l'id est le nom du dossier", async () => {
    const root = await mkdtemp(join(tmpdir(), "pod-agents-"));
    const coreIndex = new URL("../src/index.ts", import.meta.url).href;
    await mkdir(join(root, "kea"));
    await writeFile(join(root, "kea", "prompt.md"), "Prompt de Kéa.");
    await writeFile(
      join(root, "kea", "agent.ts"),
      `import { defineAgent } from ${JSON.stringify(coreIndex)};\nexport default defineAgent(${JSON.stringify({ ...base, systemPrompt: "./prompt.md" })});\n`,
    );
    const agents = await loadAgentsFromDirectory(root);
    expect(agents.map((a) => a.id)).toEqual(["kea"]);

    await mkdir(join(root, "echo"));
    await writeFile(
      join(root, "echo", "agent.ts"),
      `import { defineAgent } from ${JSON.stringify(coreIndex)};\nexport default defineAgent(${JSON.stringify(base)});\n`,
    );
    await expect(loadAgentsFromDirectory(root)).rejects.toThrow(/au lieu de « echo »/);
  });
});
