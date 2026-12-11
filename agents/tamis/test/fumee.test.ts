/**
 * Fumée : Tamis tel que le catalogue du Pod le déclare (`agent.ts`, `defineAgent` du
 * socle, chargé par `agents/index.ts`, `runDeferred` pour l'exécuteur différé) et tel que
 * la fabrique des routes d'agent l'instanciera depuis les services du socle. Le parcours
 * complet par la passerelle est dans `bout-en-bout.test.ts`.
 */
import { allToolsOf, createLinkPolicy, createMemoryLogger, isAgentDefinition, loadAgentsFromDirectory } from "@pod/core";
import { AGENTS_DIR, loadAllAgents } from "@pod/agents";
import { createDefaultRegistry } from "@pod/tools";
import { describe, expect, it } from "vitest";
import agentTamis, { OUTILS_DELEGUES_TAMIS, OUTILS_TAMIS } from "../agent.ts";
import { CONFIG_TAMIS } from "../src/config.ts";
import { bilanDiffere, issueDifferee } from "../src/differe.ts";
import type { AgentRuntime } from "../src/socle.ts";
import { creerTamisDepuisRuntime, lirePromptTamis, stockagePourEnvironnement } from "../src/tamis.ts";
import { trieur } from "./aides.ts";
import { HorlogeManuelle, QuotaSimule } from "./simulation/environnement.ts";
import { creerMondeDemo, delegationTamis, LISTES } from "./simulation/monde-demo.ts";

describe("catalogue des agents", () => {
  it("le catalogue charge Tamis sans erreur, avec son prompt", async () => {
    const agents = await loadAllAgents();
    const tamis = agents.find((a) => a.id === "tamis");
    expect(tamis).toBeDefined();
    expect(tamis?.systemPromptText).toBe(lirePromptTamis().trim());
    expect((await loadAgentsFromDirectory(AGENTS_DIR)).map((a) => a.id)).toContain("tamis");
  });

  it("agent.ts exporte un defineAgent du socle, conforme au cahier", () => {
    expect(isAgentDefinition(agentTamis)).toBe(true);
    expect(agentTamis).toMatchObject({
      id: "tamis",
      name: "Tamis",
      model: "auto",
      recommendedModel: "claude-haiku-5-5",
      maxIterations: 3,
      triggers: ["event", "schedule"],
      tools: [...OUTILS_TAMIS],
      toolsByTrigger: { event: [...OUTILS_TAMIS], schedule: [...OUTILS_TAMIS] },
    });
    expect(agentTamis.runDeferred).toBeTypeOf("function");
    // Plafonds de toute l'exécution (lot horaire compris), dérogation justifiée par le cahier.
    expect(agentTamis.limits).toMatchObject({
      maxIterations: 3,
      maxDurationMs: CONFIG_TAMIS.dureeExecutionMs,
      maxTotalTokens: CONFIG_TAMIS.jetonsExecution,
      maxOutputTokensPerCall: CONFIG_TAMIS.maxTokensSortie,
      maxToolCallsPerIteration: CONFIG_TAMIS.appelsParTour,
    });
    expect(agentTamis.limitsRationale).toMatch(/docs\/agents\/tamis\.md/);
    // Une carte tient toujours dans l'exécution, avec sa marge.
    expect(CONFIG_TAMIS.dureeExecutionMs).toBeGreaterThan(CONFIG_TAMIS.delaiSuggestionMs + CONFIG_TAMIS.margeMs);
    expect(Object.isFrozen(agentTamis)).toBe(true);
  });

  it("la passerelle accepte ses outils (registre par défaut, apply_triage compris, niveau delegated)", () => {
    const registre = createDefaultRegistry();
    expect(() => registre.assertKnown(agentTamis.id, allToolsOf(agentTamis))).not.toThrow();
    expect(agentTamis.tools).toEqual(expect.arrayContaining([...OUTILS_DELEGUES_TAMIS]));
    for (const nom of OUTILS_DELEGUES_TAMIS) expect(registre.get(nom)?.level).toBe("delegated");
    for (const nom of OUTILS_TAMIS.filter((n) => !OUTILS_DELEGUES_TAMIS.some((d) => d === n))) {
      expect(registre.get(nom)?.level, nom).toBe("propose");
    }
  });
});

describe("fumée", () => {
  it("les services du socle créent un Tamis qui trie une carte en V1 et expose ses routes", async () => {
    const { orqea } = creerMondeDemo();
    const modele = trieur();
    const logger = createMemoryLogger("debug");
    const runtime: AgentRuntime = {
      orqea: orqea.client(),
      resolveModel: async () => ({ provider: modele, model: "claude-haiku-5-5", source: "orqea_key" }),
      quota: new QuotaSimule(),
      notifier: { notify: async () => {} },
      logger,
      clock: new HorlogeManuelle("2026-12-10T09:00:00Z"),
      links: createLinkPolicy({ publicOrigin: "https://orqea.dev" }),
      environment: "test",
    };
    const hooks = creerTamisDepuisRuntime(runtime);
    expect(hooks.routes?.length).toBeGreaterThan(5);
    expect(hooks.eraseUserData).toBeTypeOf("function");
    expect(hooks.purge).toBeTypeOf("function");

    delegationTamis(orqea);
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
    const { evenement } = orqea.creerCarte({ listId: LISTES.aTrier, titre: "Le paiement échoue", source: "form" });
    // Issues telles que l'exécuteur différé les reçoit.
    expect(issueDifferee(await hooks.traiterEvenement(ctx, evenement))).toEqual({ status: "completed", reason: "suggere" });
    expect(issueDifferee(await hooks.traiterEvenement(ctx, evenement))).toEqual({ status: "skipped", reason: "deja_traite" });
    expect(bilanDiffere(await hooks.lotHoraire(ctx))).toEqual({ status: "completed", reason: "lot_termine" });
    expect(modele.requetes).toHaveLength(1);
    const journaux = logger.entries();
    expect(journaux.some((j) => j["event"] === "tamis.run" && j["outcome"] === "trie" && j["agent"] === "tamis")).toBe(true);
    expect(journaux.some((j) => j["event"] === "tamis.modele" && j["model"] === "claude-haiku-5-5")).toBe(true);
  });

  it("refuse de démarrer en production sans stockage persistant", () => {
    expect(() => stockagePourEnvironnement("production")).toThrow(/persistant/);
    expect(() => stockagePourEnvironnement("test")).not.toThrow();
  });
});
