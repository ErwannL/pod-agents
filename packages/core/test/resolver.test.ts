import { describe, expect, it } from "vitest";
import { ConfigError, EnvAiSourceProvider, ModelResolver, createScriptedProvider, type AiSourceProvider } from "../src/index.ts";
import { ctx } from "./helpers.ts";

const anthropic = createScriptedProvider([]);
const auto = createScriptedProvider([]);

describe("résolution du modèle (`model: \"auto\"`)", () => {
  it("prend le modèle recommandé avec la clé Anthropic d'Orqea", async () => {
    const r = new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: true, hasOrqeaAuto: true }), anthropic, orqeaAuto: { provider: auto, model: "qwen" } });
    const resolved = await r.resolve(ctx(), { model: "auto", recommendedModel: "claude-sonnet-5-5" });
    expect(resolved).toMatchObject({ provider: anthropic, model: "claude-sonnet-5-5", source: "orqea_key" });
    const fallback = await r.resolve(ctx(), { model: "auto" });
    expect(fallback.model).toBe("claude-sonnet-5-5");
  });

  it("bascule sur Orqea Auto sans clé Anthropic", async () => {
    const r = new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: false, hasOrqeaAuto: true }), orqeaAuto: { provider: auto, model: "qwen" } });
    const resolved = await r.resolve(ctx(), { model: "auto", recommendedModel: "claude-sonnet-5-5" });
    expect(resolved).toMatchObject({ provider: auto, model: "qwen", source: "orqea_auto" });
  });

  it("utilise la clé de l'utilisateur quand Orqea la fournit", async () => {
    const own = createScriptedProvider([]);
    const keys: string[] = [];
    const sources: AiSourceProvider = { resolve: async () => ({ kind: "anthropic", via: "user_key", apiKey: "sk-ant-user" }) };
    const r = new ModelResolver({ sources, anthropic, anthropicForKey: (k) => (keys.push(k), own) });
    const resolved = await r.resolve(ctx(), { model: "auto" });
    expect(resolved.provider).toBe(own);
    expect(resolved.source).toBe("user_key");
    expect(keys).toEqual(["sk-ant-user"]);
  });

  it("refuse un modèle imposé quand seule Orqea Auto est disponible", async () => {
    const r = new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: false, hasOrqeaAuto: true }), orqeaAuto: { provider: auto, model: "qwen" } });
    await expect(r.resolve(ctx(), { model: "claude-opus-5-5" })).rejects.toBeInstanceOf(ConfigError);
  });

  it("échoue clairement sans aucune source", async () => {
    await expect(new EnvAiSourceProvider({ hasAnthropicKey: false, hasOrqeaAuto: false }).resolve()).rejects.toBeInstanceOf(ConfigError);
  });
});
