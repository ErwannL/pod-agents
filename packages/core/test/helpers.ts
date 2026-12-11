// Outils communs aux tests du socle.

import { createLinkPolicy, defineAgent, loadAgent, type AgentConfig, type LoadedAgent } from "../src/index.ts";
import { createUserContext, type CreateUserContextInput } from "../src/gateway.ts";

export const links = createLinkPolicy({ publicOrigin: "https://orqea.test" });

export function ctx(overrides: Partial<CreateUserContextInput> = {}) {
  return createUserContext({
    token: "pod_test_token_0123456789",
    user: { id: 101, name: "alice", locale: "fr", timeZone: "Europe/Paris", plan: "pro" },
    agentId: "test",
    ...overrides,
  });
}

export async function agent(config: Partial<AgentConfig> = {}): Promise<LoadedAgent> {
  return loadAgent(
    defineAgent({
      id: "test",
      name: "Test",
      model: "auto",
      systemPrompt: "Tu es un agent de test.",
      tools: ["list_things"],
      triggers: ["chat"],
      ...config,
    }),
    "/nonexistent",
  );
}
