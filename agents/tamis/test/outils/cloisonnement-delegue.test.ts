/**
 * Cloisonnement de `apply_triage`, seul outil `delegated` du Pod.
 *
 * La suite de cloisonnement du socle (`evals/isolation`) appelle chaque outil du
 * registre par défaut en `chat`, où un outil `delegated` est toujours refusé : elle ne
 * peut pas sonder `apply_triage` (voir DECISIONS.md, « Rebranchement sur le socle »).
 * Ces tests rejouent ses sondes sous une vraie délégation, par le registre de Tamis :
 * A (Paul) ne touche jamais une ressource de B (Léa), ni un board chiffré, ni ne
 * l'emporte hors d'une délégation qui nomme l'écriture.
 */
import { ORQEA_ROUTES } from "@pod/core";
import type { tamis } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { A, B, BOARDS, delegationTamis, LISTES } from "../simulation/monde-demo.ts";
import { banc, donnees, ecritures, issue, tri } from "./banc-outils.ts";

const TOUS_LES_GESTES: tamis.Geste[] = ["label", "priority", "move_same_board"];

describe("apply_triage : refus du registre (SEC-08, SEC-14)", () => {
  it("en conversation (chat) : refusé, rien n'est lu ni écrit", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    const chat = b.orqea.contexte(b.orqea.emettreJeton(A.id));
    const avant = b.orqea.appels.length;
    const r = await b.appeler("apply_triage", tri, { ctx: chat });
    expect(r.outcome).toBe("denied");
    expect(issue(r)).toBe("not_allowed");
    expect(b.orqea.appels.length).toBe(avant);
  });

  it("délégation sans écriture sans confirmation (V1) : refusé", async () => {
    const b = await banc({ allowedWrites: [] });
    expect(b.ctx.delegation?.writesWithoutConfirmation).toEqual([]);
    const r = await b.appeler("apply_triage", tri);
    expect(r.outcome).toBe("denied");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("délégation qui ne liste pas apply_triage dans ses outils : refusé", async () => {
    const b = await banc({
      allowedWrites: TOUS_LES_GESTES,
      delegation: { tools: ["propose_triage", "propose_merge", "propose_move_board"] },
    });
    const r = await b.appeler("apply_triage", tri);
    expect(r.outcome).toBe("denied");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("un outil absent de la délégation est refusé, même en propose_* (not_allowed)", async () => {
    const b = await banc({ delegation: { tools: ["propose_triage"] } });
    const r = await b.appeler("propose_merge", { primaryId: 1001, duplicateIds: [b.carte.id] });
    expect(r.outcome).toBe("denied");
    expect(b.suggestions).toEqual([]);
  });

  it("clé hors schéma (identité, jeton, board) : l'appel entier est refusé", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    for (const intrus of [{ userId: B.id }, { ownerId: B.id }, { token: "pod_x" }, { boardId: BOARDS.juridique }]) {
      const r = await b.appeler("apply_triage", { ...tri, ...intrus });
      expect(r.outcome, Object.keys(intrus)[0]).toBe("invalid_input");
    }
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("taskId en texte ou négatif : invalid_input", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    for (const taskId of [String(b.carte.id), -1, 1.5]) {
      const r = await b.appeler("apply_triage", { ...tri, taskId });
      expect(r.outcome).toBe("invalid_input");
    }
    expect(ecritures(b.orqea)).toEqual([]);
  });
});

describe("apply_triage : refus du handler", () => {
  it("délégation d'un autre agent : refusé, même si elle nomme l'écriture", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    const d = b.orqea.delegations.get("del_paul_produit");
    if (!d) throw new Error("Délégation absente");
    d.agentId = "kea";
    const ctx = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_produit"));
    expect(ctx.agentId).toBe("kea");
    const r = await b.appeler("apply_triage", tri, { ctx });
    expect(r.outcome).toBe("denied");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("B, sous sa propre délégation, ne peut rien écrire dans l'exécution de A", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    delegationTamis(b.orqea, {
      id: "del_lea_support",
      userId: B.id,
      boardIds: [BOARDS.supportLea],
      listId: LISTES.supportLeaEntrees,
      allowedWrites: TOUS_LES_GESTES,
    });
    const ctxB = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_lea_support"));
    const r = await b.appeler("apply_triage", tri, { ctx: ctxB });
    expect(r.outcome).toBe("denied");
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.carte.etiquetteIds).toEqual([]);
  });

  it("A désigne une carte de B, une carte chiffrée ou une autre carte de son board : not_found", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    for (const taskId of [2001, 2101, 3001, 1001, 424242]) {
      const r = await b.appeler("apply_triage", { ...tri, taskId });
      expect(issue(r), String(taskId)).toBe("not_found");
    }
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it.each([
    ["une carte de B", 2001],
    ["une carte d'un board chiffré de A", 3001],
    ["une carte de A hors du board de la délégation", 1101],
  ])("exécution liée à %s : not_found, aucune écriture", async (_cas, cardId) => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES, cardId });
    const r = await b.appeler("apply_triage", tri);
    expect(issue(r)).toBe("not_found");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("étiquettes, priorité et liste de B : refusées, rien n'est écrit chez B ni chez A", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    const r = await b.appeler("apply_triage", { ...tri, labelIds: [240, 250], priorityId: 320, listId: 141, duplicateIds: [2001] });
    expect(donnees<tamis.ResultatApplication>(r)).toEqual({ appliques: 0, suggeres: 0, refuses: 5 });
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("jeton révoqué, délégation révoquée : unauthorized, rien n'est écrit", async () => {
    for (const revoquer of ["jeton", "delegation"] as const) {
      const b = await banc({ allowedWrites: TOUS_LES_GESTES });
      if (revoquer === "jeton") b.orqea.revoquerJetons(A.id);
      else b.orqea.revoquerDelegation("del_paul_produit");
      const r = await b.appeler("apply_triage", tri);
      expect(issue(r), revoquer).toBe("unauthorized");
      expect(ecritures(b.orqea)).toEqual([]);
    }
  });

  it("hors d'une exécution de Tamis (appel forgé) : relit avec le jeton de l'appelant, puis refuse", async () => {
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    // Carte de B : introuvable dès la relecture.
    expect(issue(await b.appeler("apply_triage", { ...tri, taskId: 2001 }, { lie: false }))).toBe("not_found");
    // Sa propre carte : lisible, mais rien n'est fait hors d'un tri.
    const r = await b.appeler("apply_triage", { ...tri, taskId: b.carte.id }, { lie: false });
    expect(r.isError).toBe(true);
    expect(r.outcome).toBe("not_found");
    // Sans carte : refus de forme.
    expect((await b.appeler("apply_triage", tri, { lie: false })).outcome).toBe("invalid_input");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("gestes hors délégation : jamais appliqués, redescendus en suggestion", async () => {
    const b = await banc({ allowedWrites: ["priority"] });
    const r = await b.appeler("apply_triage", tri);
    expect(donnees<tamis.ResultatApplication>(r).appliques).toBe(1);
    expect(ecritures(b.orqea).map((a) => a.path)).toEqual([`/api/mcp/tasks/${b.carte.id}/priority`]);
    const s = b.suggestions[0];
    expect(s?.etiquettes.map((e) => e.id)).toEqual([201, 202]);
    expect(s?.liste?.id).toBe(LISTES.bugs);
    expect(s?.propositions.every((p) => p.tool === "propose_triage")).toBe(true);
  });

  it("les écritures déléguées ne passent que par les routes POST du catalogue marquées delegatedWrite", async () => {
    const routes = Object.values(ORQEA_ROUTES).filter((r) => r.method === "POST" && r.delegatedWrite);
    const motifs = routes.map((r) => new RegExp(`^${r.path.replace(/:[A-Za-z]+/g, "[0-9]+")}$`));
    const b = await banc({ allowedWrites: TOUS_LES_GESTES });
    await b.appeler("apply_triage", tri);
    const faites = ecritures(b.orqea);
    expect(faites).toHaveLength(4);
    for (const appel of faites) expect(motifs.some((m) => m.test(appel.path)), appel.path).toBe(true);
  });
});
