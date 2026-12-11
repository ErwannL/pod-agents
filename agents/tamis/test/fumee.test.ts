/**
 * Fumée : Tamis tel que la passerelle l'instancie, depuis sa déclaration
 * (`agent.ts`) et les services du socle, trie une carte de bout en bout.
 */
import agentTamis from "../agent.js";
import { HorlogeManuelle, QuotaSimule } from "../simulation/environnement.js";
import { creerMondeDemo, delegationTamis, LISTES } from "../simulation/monde-demo.js";
import type { AgentRuntime, LogEntry } from "../src/socle.js";
import { ok } from "../src/socle.js";
import { stockagePourEnvironnement } from "../src/tamis.js";
import { trieur } from "./aides.js";

describe("fumée", () => {
  it("la déclaration crée un Tamis qui trie une carte en V1 et expose ses routes", async () => {
    const { orqea } = creerMondeDemo();
    const modele = trieur();
    const journaux: LogEntry[] = [];
    const runtime: AgentRuntime = {
      orqea,
      resolveModel: async () => ok(modele),
      quota: new QuotaSimule(),
      notifier: { notify: async () => {} },
      logger: { log: (entree) => journaux.push(entree) },
      clock: new HorlogeManuelle("2026-12-10T09:00:00Z"),
      environment: "test",
    };
    const hooks = agentTamis.create?.(runtime);
    expect(hooks?.onEvent).toBeTypeOf("function");
    expect(hooks?.onSchedule).toBeTypeOf("function");
    expect(hooks?.routes?.length).toBeGreaterThan(5);

    delegationTamis(orqea);
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
    const { carte, evenement } = orqea.creerCarte({ listId: LISTES.aTrier, titre: "Le paiement échoue", source: "form" });
    expect(await hooks?.onEvent?.(ctx, evenement)).toEqual({ status: "trie" });
    expect(await hooks?.onEvent?.(ctx, evenement)).toEqual({ status: "ignore", reason: "deja_traite" });
    expect(await hooks?.onSchedule?.(ctx)).toEqual({ status: "termine" });
    expect(modele.requetes).toHaveLength(1);
    expect(journaux.some((j) => j.event === "tamis.run" && j.outcome === "trie" && j.data?.["cardId"] === carte.id)).toBe(
      true,
    );
  });

  it("refuse de démarrer en production sans stockage persistant", () => {
    expect(() => stockagePourEnvironnement("production")).toThrow(/persistant/);
    expect(() => stockagePourEnvironnement("test")).not.toThrow();
  });
});
