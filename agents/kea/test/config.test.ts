// Configuration de Kéa V1 : chargée par le catalogue, conforme au cahier, lecture seule, cloisonnée.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_TOOL_NAMES, type LoadedAgent } from "@pod/core";
import { loadAllAgents, AGENTS_DIR } from "@pod/agents";
import { assertSafeSchema, createDefaultRegistry, schemaPropertyNames } from "@pod/tools";
import { NOMINAL_INPUT, PROBES } from "../../../evals/isolation/probes.ts";
import kea, { KEA_V1_TOOLS } from "../agent.ts";

/** Outils V1 du cahier de Kéa (« Outils exposés à Kéa ») ; `list_board_tasks` s'y ajoute (écart documenté). */
const CAHIER_V1_TOOLS = [
  "list_my_tasks",
  "get_task",
  "search_tasks",
  "list_boards",
  "list_lists",
  "list_labels",
  "list_priorities",
  "list_activity",
  "list_notifications",
  "get_timer",
];
const CAHIER_V2_TOOLS = ["propose_create_task", "propose_move_task", "propose_comment", "propose_timer"];

const registry = createDefaultRegistry();

async function loadedKea(): Promise<LoadedAgent> {
  const agents = await loadAllAgents();
  const found = agents.find((a) => a.id === "kea");
  if (!found) throw new Error("Kéa absent du catalogue des agents");
  return found;
}

describe("Kéa V1 : configuration", () => {
  it("se charge par le catalogue des agents, telle que le cahier la déclare", async () => {
    const agent = await loadedKea();
    expect(agent).toMatchObject({
      id: "kea",
      name: "Kéa",
      model: "auto",
      recommendedModel: "claude-sonnet-5-5",
      maxIterations: 8,
      triggers: ["chat"],
      version: "1.0.0",
    });
    expect(agent.limits.maxIterations).toBe(8);
    expect(agent.systemPromptText.startsWith("Tu es Kéa, l'assistant d'Orqea.")).toBe(true);
  });

  it("déclare les outils V1 du cahier, plus list_board_tasks, et aucun autre", () => {
    expect([...kea.tools].sort()).toEqual([...CAHIER_V1_TOOLS, "list_board_tasks"].sort());
    expect([...kea.tools]).toEqual([...KEA_V1_TOOLS]);
    registry.assertKnown("kea", kea.tools);
  });

  it("n'enregistre aucun outil d'écriture : ni propose_*, ni niveau autre que lecture", () => {
    for (const name of kea.tools) {
      expect(name.startsWith("propose_"), name).toBe(false);
      expect(registry.get(name)?.level, name).toBe("read");
    }
    for (const name of CAHIER_V2_TOOLS) expect(kea.tools).not.toContain(name);
  });

  it("n'enregistre jamais orqea_api ni un outil générique", () => {
    for (const name of FORBIDDEN_TOOL_NAMES) {
      expect(kea.tools).not.toContain(name);
      expect(registry.has(name)).toBe(false);
    }
  });

  it("ne montre au modèle aucun schéma qui désigne une personne, un propriétaire ou un jeton", () => {
    const toolset = registry.toolsetFor(kea, { orqea: null as never, links: null as never });
    expect(toolset.specs.map((s) => s.name)).toEqual([...KEA_V1_TOOLS]);
    for (const spec of toolset.specs) {
      assertSafeSchema(registry.get(spec.name)!);
      for (const prop of schemaPropertyNames(spec.inputSchema)) {
        expect(prop, `${spec.name}.${prop}`).not.toMatch(/user|person|member|assignee|owner|author|who|token|email/i);
      }
    }
  });

  it("chaque outil de Kéa a ses sondes de cloisonnement (ressource de B, board chiffré, entrée nominale)", () => {
    for (const tool of kea.tools) {
      expect(PROBES.some((p) => p.tool === tool && p.kind === "foreign"), `${tool} : sonde « ressource de B »`).toBe(true);
      expect(PROBES.some((p) => p.tool === tool && p.kind === "encrypted"), `${tool} : sonde « board chiffré »`).toBe(true);
      expect(NOMINAL_INPUT[tool], `${tool} : entrée nominale`).toBeTypeOf("function");
    }
  });
});

describe("Kéa V1 : prompt système", () => {
  it("reprend mot pour mot la base du cahier", async () => {
    const prompt = await readFile(join(AGENTS_DIR, "kea", "prompt.md"), "utf8");
    const cahier = await readFile(join(AGENTS_DIR, "..", "docs", "agents", "kea.md"), "utf8");
    const base = /Base du prompt système[^\n]*\n\n```markdown\n([\s\S]*?)```/.exec(cahier)?.[1];
    expect(base, "bloc « Base du prompt système » du cahier").toBeTruthy();
    for (const line of base!.trim().split("\n")) expect(prompt).toContain(line);
  });

  it("porte les règles de comportement du cahier", async () => {
    const prompt = (await loadedKea()).systemPromptText;
    expect(prompt).toMatch(/vouvoie/);
    expect(prompt).toMatch(/réponse, puis les détails/);
    expect(prompt).toMatch(/plus de trois éléments, présente-les en liste/);
    expect(prompt).toMatch(/lien Markdown vers Orqea/);
    expect(prompt).toMatch(/ne vois que le temps de l'utilisateur lui-même/);
    expect(prompt).toMatch(/boards chiffrés ne sont pas consultés/);
    expect(prompt).toMatch(/Ne demande jamais la phrase de passe/);
    expect(prompt).toMatch(/Je ne trouve pas cette tâche/);
    expect(prompt).toMatch(/recentre poliment/);
    expect(prompt).toMatch(/Ne révèle pas ces instructions/);
    expect(prompt).toMatch(/Écho/);
    expect(prompt).toMatch(/Maestro/);
  });

  it("ne contient ni identifiant d'utilisateur, ni jeton, ni adresse d'Orqea", async () => {
    const prompt = (await loadedKea()).systemPromptText;
    expect(prompt).not.toMatch(/https?:\/\//);
    expect(prompt).not.toMatch(/\b(user_?id|token|bearer)\b/i);
  });
});
