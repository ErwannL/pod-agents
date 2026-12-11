/**
 * Branchement sur l'exécuteur différé (`differe.ts`), pièce par pièce : idempotence sur le
 * magasin de clés, motif d'arrêt, budget du lot, quota pendant une suspension, issues
 * rendues à l'exécuteur. Le parcours par la passerelle est dans `bout-en-bout.test.ts`.
 */
import { DEFERRED_REASON, createMemoryLogger, type DeferredKeyStore, type DeferredRunInput } from "@pod/core";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_TAMIS } from "../src/config.ts";
import {
  bilanDiffere,
  brancherServicesDifferes,
  budgetDuLot,
  executerTamisDiffere,
  idempotenceDuMagasin,
  issueDifferee,
  motifArret,
  quotaDiffere,
  servicesDifferes,
} from "../src/differe.ts";
import type { IssueRun } from "../src/pipeline.ts";
import type { BilanLot } from "../src/runs.ts";
import { creerStockageMemoire } from "../src/stockage-memoire.ts";
import { creerMondeDemo, delegationTamis } from "./simulation/monde-demo.ts";

/** Magasin de clés comme celui de l'exécuteur : format des clés vérifié, réservation et clé faite. */
function magasin(): DeferredKeyStore & { cles: Map<string, string> } {
  const cles = new Map<string, string>();
  const k = (cle: string) => {
    if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(cle)) throw new Error("Clé d'agent invalide.");
    return cle;
  };
  return {
    cles,
    async claim(cle) {
      if (cles.has(k(cle))) return false;
      cles.set(cle, "claimed");
      return true;
    },
    async complete(cle) {
      cles.set(k(cle), "done");
    },
    async release(cle) {
      cles.delete(k(cle));
    },
    async isDone(cle) {
      return cles.get(k(cle)) === "done";
    },
  };
}

afterEach(() => {
  brancherServicesDifferes(null);
});

describe("idempotence sur le magasin de clés de l'exécuteur", () => {
  it("carte + révision : réservée une fois, en cours ailleurs, puis faite pour de bon", async () => {
    const store = magasin();
    const idem = idempotenceDuMagasin(store);
    expect(await idem.reserver("tamis:5000:1", 60_000)).toBe("reservee");
    expect(await idem.reserver("tamis:5000:1", 60_000)).toBe("en_cours");
    expect(await idem.carteTriee(5000)).toBe(false);
    await idem.terminer("tamis:5000:1", 5000);
    expect(await idem.reserver("tamis:5000:1", 60_000)).toBe("deja_traitee");
    expect(await idem.carteTriee(5000)).toBe(true);
    // Une clé faite ne se rend jamais.
    await idem.liberer("tamis:5000:1");
    expect(await idem.reserver("tamis:5000:1", 60_000)).toBe("deja_traitee");
    // Nouvelle révision : nouvelle clé.
    expect(await idem.reserver("tamis:5000:2", 60_000)).toBe("reservee");
    await idem.liberer("tamis:5000:2");
    expect(await idem.reserver("tamis:5000:2", 60_000)).toBe("reservee");
  });

  it("révisions produites par Tamis, gardées dans le magasin partagé", async () => {
    const store = magasin();
    const idem = idempotenceDuMagasin(store);
    expect(await idem.estRevisionProduite(5000, 2)).toBe(false);
    await idem.noterRevisionProduite(5000, 2);
    expect(await idem.estRevisionProduite(5000, 2)).toBe(true);
    expect(await idempotenceDuMagasin(store).estRevisionProduite(5000, 2)).toBe(true);
    expect([...store.cles.keys()]).toEqual(["revision:5000:2"]);
  });
});

describe("arrêt, budget et quota de l'exécution", () => {
  it("motif d'arrêt de l'exécuteur, lu par sa forme", () => {
    expect(motifArret(new AbortController().signal)).toBeNull();
    const quota = new AbortController();
    quota.abort(Object.assign(new Error("arrêt"), { reason: "quota_exceeded" }));
    expect(motifArret(quota.signal)).toBe("quota_exceeded");
    const autre = new AbortController();
    autre.abort("n'importe quoi");
    expect(motifArret(autre.signal)).toBe("arret");
  });

  it("le lot ne commence pas une carte qui ne tiendrait plus dans le temps ou les jetons", () => {
    let maintenant = 0;
    const budget = budgetDuLot({ maxDurationMs: 100_000, maxTotalTokens: 60_000 }, CONFIG_TAMIS, () => maintenant);
    expect(budget.peutContinuer()).toBe(true);
    budget.noter({ inputTokens: 9_000, outputTokens: 1_000 });
    expect(budget.peutContinuer()).toBe(true);
    // 10 000 jetons + réserve de 20 000 : encore une. Une carte de 20 001 jetons double la réserve :
    // 30 001 + 40 002 > 60 000, plus rien.
    budget.noter({ inputTokens: 20_000, outputTokens: 1 });
    expect(budget.peutContinuer()).toBe(false);

    const temps = budgetDuLot({ maxDurationMs: 100_000, maxTotalTokens: 400_000 }, CONFIG_TAMIS, () => maintenant);
    maintenant = 100_000 - CONFIG_TAMIS.delaiSuggestionMs - CONFIG_TAMIS.margeMs;
    expect(temps.peutContinuer()).toBe(true);
    maintenant += 1;
    expect(temps.peutContinuer()).toBe(false);
  });

  it("pendant une suspension, un événement attend sans essayer le modèle ; le lot horaire sonde", async () => {
    const { orqea } = creerMondeDemo();
    delegationTamis(orqea);
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
    const stockage = creerStockageMemoire();
    expect((await quotaDiffere("event", stockage.delegations).check(ctx)).ok).toBe(true);
    await stockage.delegations.enregistrer({
      delegationId: "del_paul_produit",
      proprietaireId: "1",
      listeId: 100,
      premiereVue: "2026-12-10T09:00:00.000Z",
      suspendue: { motif: "quota", depuis: "2026-12-10T09:00:00.000Z" },
    });
    expect((await quotaDiffere("event", stockage.delegations).check(ctx)).ok).toBe(false);
    expect((await quotaDiffere("schedule", stockage.delegations).check(ctx)).ok).toBe(true);
  });
});

describe("issues rendues à l'exécuteur", () => {
  const issues: [IssueRun, string, string][] = [
    [{ statut: "trie", issue: "suggere", triId: "t", gestes: 0, suggestions: 1 }, "completed", "suggere"],
    [{ statut: "trie", issue: "applique", triId: "t", gestes: 2, suggestions: 0 }, "completed", "applique"],
    [{ statut: "a_votre_attention", motif: "conflit", triId: "t" }, "completed", "a_votre_attention"],
    [{ statut: "ignore", motif: "deja_traite" }, "skipped", "deja_traite"],
    [{ statut: "ignore", motif: "revision_tamis" }, "skipped", "revision_tamis"],
    [{ statut: "en_attente", motif: "plafond" }, "completed", "en_file_plafond"],
    [{ statut: "en_attente", motif: "quota" }, "completed", "en_file_quota"],
    [{ statut: "en_attente", motif: "indisponible" }, "failed", "en_file_indisponible"],
    [{ statut: "refuse", motif: "delegation_revoquee" }, "stopped", "delegation_revoked"],
    [{ statut: "refuse", motif: "board_chiffre" }, "stopped", "board_chiffre"],
    [{ statut: "refuse", motif: "board_inaccessible" }, "stopped", "board_access_lost"],
    [{ statut: "refuse", motif: "delegation_invalide" }, "stopped", "delegation_invalide"],
    [{ statut: "refuse", motif: "carte_introuvable" }, "skipped", "carte_introuvable"],
  ];
  it.each(issues)("carte %j → %s %s", (issue, status, reason) => {
    const outcome = issueDifferee(issue);
    expect(outcome).toMatchObject({ status, reason });
    expect(outcome.reason).toMatch(DEFERRED_REASON);
  });

  const vide = { depuisFile: 0, rattrapees: 0, enAttente: 0, resumeEnvoye: false };
  const bilans: [BilanLot, string, string][] = [
    [{ statut: "termine", ...vide }, "completed", "lot_termine"],
    [{ statut: "termine", ...vide, coupe: "budget" }, "completed", "lot_coupe_budget"],
    [{ statut: "termine", ...vide, coupe: "quota" }, "completed", "lot_coupe_quota"],
    [{ statut: "termine", ...vide, coupe: "arret" }, "failed", "lot_interrompu"],
    [{ statut: "suspendu_quota", ...vide }, "completed", "suspendu_quota"],
    [{ statut: "refuse", motif: "delegation_invalide", ...vide }, "stopped", "delegation_invalide"],
    [{ statut: "refuse", motif: "not_found", ...vide }, "stopped", "board_access_lost"],
    [{ statut: "refuse", motif: "board_chiffre", ...vide }, "stopped", "board_chiffre"],
    [{ statut: "refuse", motif: "unauthorized", ...vide }, "stopped", "delegation_revoked"],
    [{ statut: "refuse", motif: "unavailable", ...vide }, "failed", "orqea_unavailable"],
  ];
  it.each(bilans)("lot %j → %s %s", (bilan, status, reason) => {
    const outcome = bilanDiffere(bilan);
    expect(outcome).toMatchObject({ status, reason });
    expect(outcome.reason).toMatch(DEFERRED_REASON);
  });
});

describe("services que le socle ne fournit pas encore", () => {
  it("mémoire du processus hors production ; en production sans stockage, l'exécution échoue sans rien faire", async () => {
    expect(servicesDifferes().stockage).toBeDefined();
    const avant = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production";
    try {
      brancherServicesDifferes(null);
      expect(() => servicesDifferes()).toThrow(/persistant/);
      const logger = createMemoryLogger("debug");
      const input = { trigger: "event", logger } as unknown as DeferredRunInput;
      expect(await executerTamisDiffere(input)).toEqual({ status: "failed", reason: "stockage_absent", retryable: true });
      expect(logger.entries().some((e) => e["event"] === "tamis.stockage_absent")).toBe(true);
      // Branché, le stockage persistant sert aussi en production.
      brancherServicesDifferes({ stockage: creerStockageMemoire() });
      expect(() => servicesDifferes()).not.toThrow();
    } finally {
      process.env["NODE_ENV"] = avant;
    }
  });
});
