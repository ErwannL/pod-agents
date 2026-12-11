// Kéa derrière la passerelle : chargé par le catalogue, listé par GET /agents, et une question de bout
// en bout en SSE (jeton pod → identité Orqea → outils → réponse avec liens), modèle scripté.

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EnvAiSourceProvider,
  ModelResolver,
  OrqeaClient,
  createLinkPolicy,
  createMemoryLogger,
  createScriptedProvider,
  type ScriptedProvider,
} from "@pod/core";
import { loadAllAgents } from "@pod/agents";
import {
  AgentDailyCap,
  AgentSwitchboard,
  MemoryConversationStore,
  MemorySharedState,
  OrqeaPlanQuota,
  PodAuthenticator,
  RunRegistry,
  createApp,
} from "@pod/gateway";
import { createDefaultRegistry } from "@pod/tools";
import { startFakeOrqea, type FakeOrqea } from "../../../evals/support/fakeOrqea.ts";
import { DEMO_NOW, DEMO_PUBLIC_ORIGIN, DEMO_TOKENS, TASKS, cardUrl, demoWorld } from "../../../evals/kea/fixtures/demoWorld.ts";

let fake: FakeOrqea;
let app: ReturnType<typeof createApp>;
let runs: RunRegistry;
let provider: ScriptedProvider;
const logger = createMemoryLogger("debug");

beforeAll(async () => {
  fake = await startFakeOrqea(demoWorld());
  const orqea = new OrqeaClient({ baseUrl: fake.url, logger });
  const state = new MemorySharedState();
  runs = new RunRegistry(state);
  await runs.start();
  provider = createScriptedProvider((req) =>
    req.toolResults.length === 0
      ? { text: "Je regarde vos tâches.", toolCalls: [{ name: "list_my_tasks", input: { due: "overdue" } }] }
      : {
          text: [
            "\n\nVous avez 2 tâches en retard :\n",
            ...(JSON.parse(req.toolResults[0]!.content).tasks as Array<{ title: string; url: string }>).map((t) => `- [${t.title}](${t.url})\n`),
          ],
        },
  );
  app = createApp({
    agents: await loadAllAgents(),
    registry: createDefaultRegistry(),
    orqea,
    auth: new PodAuthenticator(orqea),
    links: createLinkPolicy({ publicOrigin: DEMO_PUBLIC_ORIGIN }),
    models: new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: true, hasOrqeaAuto: false }), anthropic: provider }),
    conversations: new MemoryConversationStore(),
    state,
    runs,
    switches: new AgentSwitchboard(state),
    dailyCap: new AgentDailyCap(state),
    planQuota: new OrqeaPlanQuota(orqea, null),
    logger,
    secrets: {},
    now: () => DEMO_NOW,
  });
});
afterAll(async () => {
  await runs.stop();
  await fake.close();
});

describe("Kéa derrière la passerelle", () => {
  it("est listé par GET /agents", async () => {
    const res = await request(app).get("/agents").set("authorization", `Bearer ${DEMO_TOKENS.camille}`);
    expect(res.status).toBe(200);
    expect(res.body.agents).toContainEqual({
      id: "kea",
      name: "Kéa",
      description: "Répond à vos questions sur vos tâches, vos boards, vos échéances et l'activité récente.",
      version: "1.0.0",
      enabled: true,
      dailyLimit: 30,
    });
  });

  it("répond en SSE : activité « Kéa consulte vos tâches… », texte avec un lien par carte, modèle recommandé", async () => {
    const res = await request(app)
      .post("/agents/kea/chat")
      .set("authorization", `Bearer ${DEMO_TOKENS.camille}`)
      .send({ message: "Qu'est-ce que j'ai en retard ?" })
      .buffer(true)
      .parse((r, cb) => {
        let data = "";
        r.setEncoding("utf8");
        r.on("data", (c: string) => (data += c));
        r.on("end", () => cb(null, data));
      });
    expect(res.status).toBe(200);
    const events = (res.body as string)
      .split("\n\n")
      .filter((b) => b.startsWith("event:"))
      .map((b) => ({ event: b.split("\n")[0]!.slice(6).trim(), data: JSON.parse(b.split("\n").find((l) => l.startsWith("data:"))!.slice(5)) }));
    expect(events[0]!.event).toBe("start");
    expect(events.find((e) => e.event === "tool")!.data).toMatchObject({ phase: "start", name: "list_my_tasks", label: "consulte vos tâches…" });
    const text = events.filter((e) => e.event === "text").map((e) => e.data.text as string).join("");
    expect(text).toContain(`[Préparer la campagne de Noël](${cardUrl(TASKS.campagneNoel)})`);
    expect(text).toContain(`[Relire le communiqué de presse](${cardUrl(TASKS.communique)})`);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { outcome: "completed" } });
    expect(provider.requests[0]!.options.model).toBe("claude-sonnet-5-5");
    // L'identité vient du jeton (GET /api/user/me), le quota du plan est décompté, et rien de B n'est lu.
    expect(fake.requests.map((r) => r.path)).toEqual(expect.arrayContaining(["/api/user/me", "/api/pod/ai-executions", "/api/mcp/tasks"]));
    expect(fake.requests.every((r) => r.userId === null || r.userId === 501)).toBe(true);
    // Ni jeton ni contenu de carte dans les logs.
    const logs = logger.lines.join("\n");
    expect(logs).not.toContain(DEMO_TOKENS.camille);
    expect(logs).not.toContain("campagne de Noël");
  });
});
