import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, type ModelResolver } from "@pod/core";
import { CAROL_TOKEN, SECRETS, TOKENS, chat, harness, type Harness } from "./helpers.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("authentification par jeton pod (SEC-01)", () => {
  it("refuse l'absence de jeton, un jeton inconnu, révoqué ou d'une autre portée", async () => {
    h = await harness();
    expect((await request(h.app).get("/agents")).status).toBe(401);
    expect((await request(h.app).get("/agents").set(bearer("tok_inconnu_0123456789"))).body).toEqual({ code: "UNAUTHORIZED" });
    const revoked = await request(h.app).get("/agents").set(bearer(TOKENS.aliceRevoked));
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe("TOKEN_REVOKED");
    const scope = await request(h.app).get("/agents").set(bearer(TOKENS.aliceWrongScope));
    expect(scope.status).toBe(403);
    expect(scope.body.code).toBe("TOKEN_SCOPE");
  });

  it("répond 503 clair si Orqea est indisponible, sans planter", async () => {
    h = await harness();
    h.fake.setDown(true);
    const res = await request(h.app).get("/agents").set(bearer(TOKENS.alice));
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: "ORQEA_UNAVAILABLE", retryable: true });
    h.fake.setDown(false);
    expect((await request(h.app).get("/agents").set(bearer(TOKENS.alice))).status).toBe(200);
  });

  it("garde l'identité en cache 60 s au plus", async () => {
    h = await harness();
    const meCalls = () => h.fake.requests.filter((r) => r.path === "/api/user/me").length;
    await request(h.app).get("/agents").set(bearer(TOKENS.alice));
    await request(h.app).get("/agents").set(bearer(TOKENS.alice));
    expect(meCalls()).toBe(1);
    h.clock.now += 59_000;
    await request(h.app).get("/agents").set(bearer(TOKENS.alice));
    expect(meCalls()).toBe(1);
    h.clock.now += 2_000;
    await request(h.app).get("/agents").set(bearer(TOKENS.alice));
    expect(meCalls()).toBe(2);
  });

  it("n'accepte aucune identité dans le corps de la requête", async () => {
    h = await harness();
    const res = await chat(h, TOKENS.alice, { message: "Bonjour", userId: 202 });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ code: "INVALID_REQUEST" });
  });
});

describe("GET /agents", () => {
  it("liste les agents du plan de l'utilisateur, avec leur état", async () => {
    h = await harness({ agent: { plans: ["pro"] } });
    const alice = await request(h.app).get("/agents").set(bearer(TOKENS.alice));
    expect(alice.body.agents).toEqual([{ id: "test", name: "Test", description: null, version: null, enabled: true, dailyLimit: 5 }]);
    const carol = await request(h.app).get("/agents").set(bearer(CAROL_TOKEN));
    expect(carol.body.agents).toEqual([]);
  });
});

describe("POST /agents/:agentId/chat (SSE)", () => {
  it("diffuse start, activité d'outil, texte, puis done ; et garde la conversation", async () => {
    h = await harness({
      script: [{ text: "Je regarde.", toolCalls: [{ name: "list_my_tasks", input: {} }] }, (req) => ({ text: `Vous avez ${JSON.parse(req.toolResults[0]!.content).count} cartes.` })],
    });
    const res = await chat(h, TOKENS.alice, { message: "Mes tâches ?" });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-cache");
    expect(res.headers["x-accel-buffering"]).toBe("no");
    const names = res.events.map((e) => e.event);
    expect(names[0]).toBe("start");
    expect(names).toContain("tool");
    expect(names.at(-1)).toBe("done");
    const tool = res.events.find((e) => e.event === "tool" && e.data.phase === "start");
    expect(tool?.data).toMatchObject({ name: "list_my_tasks", label: "consulte vos tâches…" });
    const text = res.events.filter((e) => e.event === "text").map((e) => e.data.text).join("");
    expect(text).toBe("Je regarde.Vous avez 3 cartes.");
    const done = res.events.at(-1)!.data;
    expect(done.outcome).toBe("completed");

    const conversationId = String(res.events[0]!.data.conversationId);
    const list = await request(h.app).get("/agents/test/conversations").set(bearer(TOKENS.alice));
    expect(list.body.conversations).toHaveLength(1);
    expect(list.body.conversations[0]).toMatchObject({ id: conversationId, title: "Mes tâches ?" });
    const detail = await request(h.app).get(`/agents/test/conversations/${conversationId}`).set(bearer(TOKENS.alice));
    expect(detail.body.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
  });

  it("reprend l'historique d'une conversation existante", async () => {
    h = await harness();
    const first = await chat(h, TOKENS.alice, { message: "Premier message" });
    const conversationId = first.events[0]!.data.conversationId;
    await chat(h, TOKENS.alice, { message: "Second message", conversationId });
    const history = h.provider.requests.at(-1)!.options.history;
    expect(history).toEqual([
      { role: "user", text: "Premier message" },
      { role: "assistant", text: "Bonjour." },
    ]);
  });

  it("une conversation d'un autre utilisateur n'existe pas (404)", async () => {
    h = await harness();
    const alice = await chat(h, TOKENS.alice, { message: "Secret d'Alice" });
    const conversationId = String(alice.events[0]!.data.conversationId);
    const bob = await chat(h, TOKENS.bob, { message: "Je tente", conversationId });
    expect(bob.status).toBe(404);
    expect((await request(h.app).get(`/agents/test/conversations/${conversationId}`).set(bearer(TOKENS.bob))).status).toBe(404);
    expect((await request(h.app).delete(`/agents/test/conversations/${conversationId}`).set(bearer(TOKENS.bob))).status).toBe(404);
    expect((await request(h.app).get("/agents/test/conversations").set(bearer(TOKENS.bob))).body.conversations).toEqual([]);
    expect((await request(h.app).delete(`/agents/test/conversations/${conversationId}`).set(bearer(TOKENS.alice))).status).toBe(204);
    expect((await request(h.app).get("/agents/test/conversations").set(bearer(TOKENS.alice))).body.conversations).toEqual([]);
  });

  it("agent inconnu : 404", async () => {
    h = await harness();
    expect((await chat(h, TOKENS.alice, { message: "x" }, "inconnu")).status).toBe(404);
  });

  it("valide le message (vide, trop long, champ en plus)", async () => {
    h = await harness();
    expect((await chat(h, TOKENS.alice, { message: "   " })).status).toBe(400);
    expect((await chat(h, TOKENS.alice, { message: "x".repeat(4_001) })).status).toBe(400);
    expect((await chat(h, TOKENS.alice, { message: "x", conversationId: "pas-un-uuid" })).status).toBe(400);
  });

  it("dit l'arrêt aux 8 itérations dans le flux", async () => {
    h = await harness({ script: () => ({ toolCalls: [{ name: "list_my_tasks", input: {} }] }) });
    const res = await chat(h, TOKENS.alice, { message: "Boucle" });
    expect(res.events.find((e) => e.event === "stopped")?.data.reason).toBe("max_iterations");
    expect(res.events.at(-1)!.data.outcome).toBe("max_iterations");
  });
});

describe("quotas", () => {
  it("relaie le refus du quota IA du plan avec un message clair et le lien des offres", async () => {
    h = await harness();
    const res = await chat(h, CAROL_TOKEN, { message: "Bonjour" });
    expect(res.status).toBe(402);
    expect(res.json).toMatchObject({ code: "AI_QUOTA_EXCEEDED", upgradeUrl: "https://orqea.test/pricing", retryable: false });
    expect(String(res.json!.message)).toMatch(/quota IA/);
    expect(h.provider.requests).toHaveLength(0);
  });

  it("décompte chaque message sur le quota du plan (Orqea)", async () => {
    h = await harness();
    await chat(h, TOKENS.alice, { message: "Un" });
    await chat(h, TOKENS.alice, { message: "Deux" });
    expect(h.fake.requests.filter((r) => r.method === "POST" && r.path === "/api/pod/ai-executions")).toHaveLength(2);
  });

  it("applique le plafond par agent et par jour, remis à zéro le lendemain", async () => {
    h = await harness({ deps: { dailyLimits: { test: 2 } } });
    expect((await chat(h, TOKENS.alice, { message: "1" })).status).toBe(200);
    expect((await chat(h, TOKENS.alice, { message: "2" })).status).toBe(200);
    const third = await chat(h, TOKENS.alice, { message: "3" });
    expect(third.status).toBe(429);
    expect(third.json).toMatchObject({ code: "AGENT_DAILY_LIMIT" });
    expect((await chat(h, TOKENS.bob, { message: "1" })).status).toBe(200);
    h.clock.now += 86_400_000;
    expect((await chat(h, TOKENS.alice, { message: "4" })).status).toBe(200);
  });

  it("ne décompte rien si le modèle est indisponible", async () => {
    const failing = { resolve: async () => Promise.reject(new ConfigError("aucune source")) } as unknown as ModelResolver;
    h = await harness({ deps: { models: failing } });
    const res = await chat(h, TOKENS.alice, { message: "Bonjour" });
    expect(res.status).toBe(503);
    expect(res.json).toMatchObject({ code: "MODEL_UNAVAILABLE", retryable: true });
    expect(h.fake.requests.some((r) => r.path === "/api/pod/ai-executions")).toBe(false);
  });

  it("limite les flux simultanés par utilisateur", async () => {
    h = await harness({ deps: { maxStreamsPerUser: 1 } });
    await h.deps.runs.acquireSlot("101", 1);
    const res = await chat(h, TOKENS.alice, { message: "Bonjour" });
    expect(res.status).toBe(429);
    expect(res.json).toEqual({ code: "TOO_MANY_STREAMS" });
  });
});

describe("interrupteur par agent", () => {
  it("coupe un agent sans redéploiement (route d'administration à secret dédié)", async () => {
    h = await harness();
    expect((await request(h.app).put("/admin/agents/test/switch").send({ enabled: false })).status).toBe(401);
    expect((await request(h.app).put("/admin/agents/test/switch").set(bearer(SECRETS.erasure)).send({ enabled: false })).status).toBe(401);
    const off = await request(h.app).put("/admin/agents/test/switch").set(bearer(SECRETS.admin)).send({ enabled: false });
    expect(off.body).toEqual({ id: "test", enabled: false });
    const res = await chat(h, TOKENS.alice, { message: "Bonjour" });
    expect(res.status).toBe(503);
    expect(res.json).toMatchObject({ code: "AGENT_DISABLED" });
    expect((await request(h.app).get("/agents").set(bearer(TOKENS.alice))).body.agents[0].enabled).toBe(false);
    await request(h.app).put("/admin/agents/test/switch").set(bearer(SECRETS.admin)).send({ enabled: true });
    expect((await chat(h, TOKENS.alice, { message: "Bonjour" })).status).toBe(200);
    const admin = await request(h.app).get("/admin/agents").set(bearer(SECRETS.admin));
    expect(admin.body.agents[0]).toMatchObject({ id: "test", enabled: true });
  });
});

describe("routes de service", () => {
  it("DELETE /users/:id/data efface toutes les conversations de l'utilisateur (secret d'effacement)", async () => {
    h = await harness();
    await chat(h, TOKENS.alice, { message: "Un" });
    await chat(h, TOKENS.alice, { message: "Deux" });
    await chat(h, TOKENS.bob, { message: "Bob" });
    expect((await request(h.app).delete("/users/101/data")).status).toBe(401);
    expect((await request(h.app).delete("/users/101/data").set(bearer(SECRETS.runs))).status).toBe(401);
    const exported = await request(h.app).get("/users/101/data").set(bearer(SECRETS.erasure));
    expect(exported.body.conversations).toHaveLength(2);
    const del = await request(h.app).delete("/users/101/data").set(bearer(SECRETS.erasure));
    expect(del.body).toEqual({ deleted: 2, deferredKeys: 0 });
    expect((await request(h.app).delete("/users/101/data").set(bearer(SECRETS.erasure))).body).toEqual({ deleted: 0, deferredKeys: 0 });
    expect((await request(h.app).get("/agents/test/conversations").set(bearer(TOKENS.alice))).body.conversations).toEqual([]);
    expect((await request(h.app).get("/agents/test/conversations").set(bearer(TOKENS.bob))).body.conversations).toHaveLength(1);
  });

  it("POST /agents/:id/runs : secret dédié, validation, squelette non implémenté", async () => {
    h = await harness();
    const body = { trigger: "schedule", delegationId: "d1", idempotencyKey: "run-2026-12-10" };
    expect((await request(h.app).post("/agents/test/runs").set(bearer(TOKENS.alice)).send(body)).status).toBe(401);
    expect((await request(h.app).post("/agents/test/runs").set(bearer(SECRETS.admin)).send(body)).status).toBe(401);
    const event = { type: "card.created", boardId: "5", listId: "12", cardId: "900", revision: 1, actor: "101", source: "form" };
    expect((await request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send({ ...body, trigger: "event", event })).status).toBe(422);
    expect((await request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send({ ...body, userId: 1 })).status).toBe(400);
    const res = await request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send(body);
    expect(res.status).toBe(501);
    expect(res.body.code).toBe("DEFERRED_RUNS_NOT_IMPLEMENTED");
  });

  it("POST /agents/:id/runs : idempotent avec un exécuteur branché", async () => {
    const enqueued: string[] = [];
    h = await harness({ deps: { deferredRunner: { enqueue: async (r) => (enqueued.push(r.idempotencyKey), { runId: "r1" }) } } });
    const body = { trigger: "schedule", delegationId: "d1", idempotencyKey: "run-2026-12-10" };
    expect((await request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send(body)).status).toBe(202);
    expect((await request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send(body)).status).toBe(409);
    expect(enqueued).toEqual(["run-2026-12-10"]);
  });

  it("POST /agents/:id/runs : événement typé, exigé pour trigger=event seulement", async () => {
    const received: unknown[] = [];
    h = await harness({
      agent: { triggers: ["chat", "event"] },
      deps: { deferredRunner: { enqueue: async (r) => (received.push(r.event), { runId: "r1" }) } },
    });
    const post = (b: unknown) => request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send(b as object);
    const base = { trigger: "event", delegationId: "d1" };
    const event = { type: "form.submitted", boardId: "5", listId: "12", cardId: "900", revision: 3, actor: "101", source: "form" };
    expect((await post({ ...base, idempotencyKey: "evt-000001" })).status).toBe(400);
    expect((await post({ ...base, idempotencyKey: "evt-000002", event: { ...event, title: "contenu de carte" } })).status).toBe(400);
    expect((await post({ ...base, idempotencyKey: "evt-000003", event: { ...event, boardId: "../x" } })).status).toBe(400);
    expect((await post({ trigger: "schedule", delegationId: "d1", idempotencyKey: "evt-000004", event })).status).toBe(400);
    expect((await post({ ...base, idempotencyKey: "evt-000005", event })).status).toBe(202);
    expect(received).toEqual([event]);
  });

  it("POST /agents/:id/runs : identifiant d'exécution de CI facultatif dans l'événement", async () => {
    const received: unknown[] = [];
    h = await harness({
      agent: { triggers: ["chat", "event"] },
      deps: { deferredRunner: { enqueue: async (r) => (received.push(r.event), { runId: "r1" }) } },
    });
    const post = (b: unknown) => request(h.app).post("/agents/test/runs").set(bearer(SECRETS.runs)).send(b as object);
    const base = { trigger: "event", delegationId: "d1" };
    const event = { type: "ci_run.failed", boardId: "5", cardId: "900", ciRunId: "9876543210" };
    expect((await post({ ...base, idempotencyKey: "ci-000001", event: { ...event, ciRunId: "../x" } })).status).toBe(400);
    expect((await post({ ...base, idempotencyKey: "ci-000002", event: { ...event, ciRunId: "" } })).status).toBe(400);
    expect((await post({ ...base, idempotencyKey: "ci-000003", event: { ...event, ciRunId: 42 } })).status).toBe(400);
    expect((await post({ ...base, idempotencyKey: "ci-000004", event })).status).toBe(202);
    expect(received).toEqual([event]);
  });

  it("GET /healthz", async () => {
    h = await harness();
    expect((await request(h.app).get("/healthz")).body).toEqual({ ok: true });
  });
});

describe("journalisation de la passerelle", () => {
  it("n'écrit jamais le jeton, le message ni le contenu des cartes", async () => {
    h = await harness({ script: [{ toolCalls: [{ name: "get_task", input: { taskId: 1101 } }] }, { text: "La carte « Rédiger le plan Alpha »." }] });
    await chat(h, TOKENS.alice, { message: "Message très personnel" });
    const all = h.logger.lines.join("\n");
    expect(all).toContain("http.request");
    expect(all).toContain("chat.usage");
    expect(all).not.toContain(TOKENS.alice);
    expect(all).not.toContain("Message très personnel");
    expect(all).not.toContain("Rédiger le plan");
    expect(all).not.toContain("/conversations/");
  });

  it("renvoie l'identifiant de corrélation", async () => {
    h = await harness();
    const res = await request(h.app).get("/healthz").set("x-request-id", "abcdef12-3456");
    expect(res.headers["x-request-id"]).toBe("abcdef12-3456");
  });
});
