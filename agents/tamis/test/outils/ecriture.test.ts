/**
 * Outils d'écriture de Tamis, appelés par le registre du socle (sans modèle) :
 * - `propose_triage` n'écrit rien dans Orqea, il stocke les propositions exactes ;
 * - `apply_triage` n'applique que les gestes délégués, sur la carte de l'exécution ;
 * - fusion et changement de board restent des propositions ;
 * - A ne touche jamais une ressource de B, ni un board chiffré.
 *
 * Chaque appel passe par `ToolRegistry.toolsetFor(...).execute` : droits du registre
 * (délégation, niveau `delegated`, objet strict), puis contrôles du handler.
 */
import { OrqeaClient } from "@pod/core";
import { parseProposal } from "@pod/proposals";
import { tamis } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { A, BOARDS, delegationTamis, LISTES } from "../simulation/monde-demo.ts";
import { ORIGINE_SIMULEE } from "../simulation/orqea-simule.ts";
import { banc, donnees, ecritures, issue, tri } from "./banc-outils.ts";

describe("propose_triage (V1)", () => {
  it("stocke la suggestion et ses propositions exactes, sans rien écrire dans Orqea", async () => {
    const b = await banc();
    const r = await b.appeler("propose_triage", tri);
    expect(issue(r)).toBe("ok");
    expect(r.outcome).toBe("ok");
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.suggestions).toHaveLength(1);
    const s = b.suggestions[0]!;
    expect(s.etiquettes.map((e) => e.titre)).toEqual(["Bug", "Paiement"]);
    expect(s.priorite?.titre).toBe("Urgente");
    expect(s.liste?.titre).toBe("Bugs");
    expect(s.doublonIds).toEqual([1001]);
    expect(s.propositions.every(tamis.estPropositionTamis)).toBe(true);
    expect(s.propositions.map((p) => p.call)).toContainEqual({
      method: "POST",
      path: "/api/cards/bulk",
      body: { card_ids: [b.carte.id], operations: [{ type: "move", list_id: LISTES.bugs, placement: "top" }] },
    });
    // Le registre du socle valide la proposition et la remonte au front ; le modèle ne voit qu'un résumé.
    expect(parseProposal(r.proposal)).toEqual(s.propositions[0]);
    expect(donnees<{ proposed: boolean }>(r).proposed).toBe(true);
    expect(r.content).not.toContain("/api/");
  });

  it("A désigne des ressources de B : rien n'en reste dans la suggestion", async () => {
    // Même si un candidat de Léa s'était glissé (recherche fautive), la relecture l'écarte.
    const b = await banc({ candidats: [1001, 2001, 2101] });
    const r = await b.appeler("propose_triage", {
      ...tri,
      labelIds: [240, 250, 201],
      priorityId: 320,
      listId: 141,
      duplicateIds: [2001, 2101, 1001],
    });
    expect(issue(r)).toBe("ok");
    const s = b.suggestions[0]!;
    expect(s.etiquettes.map((e) => e.id)).toEqual([201]);
    expect(s.priorite).toBeNull();
    expect(s.liste).toBeNull();
    expect(s.doublonIds).toEqual([1001]);
    expect(JSON.stringify(s)).not.toMatch(/\b(240|250|320|141|2001|2101)\b/);
    expect(b.etat.compteRendu.refus).toBeGreaterThanOrEqual(5);
  });

  it("une clé hors schéma (userId, token…) fait refuser l'appel entier par le registre", async () => {
    const b = await banc();
    for (const intrus of [{ userId: 2 }, { token: "x" }, { boardId: BOARDS.juridique }]) {
      const r = await b.appeler("propose_triage", { ...tri, ...intrus });
      expect(r.outcome).toBe("invalid_input");
    }
    expect(b.suggestions).toEqual([]);
  });

  it("une autre carte que celle de l'exécution : not_found, rien n'est lu ni stocké", async () => {
    const b = await banc();
    const avant = b.orqea.appels.length;
    const r = await b.appeler("propose_triage", { ...tri, taskId: 1001 });
    expect(issue(r)).toBe("not_found");
    expect(b.orqea.appels.length).toBe(avant);
    expect(b.suggestions).toEqual([]);
  });

  it("refuse une exécution sous une autre délégation que celle de la portée", async () => {
    const b = await banc();
    delegationTamis(b.orqea, { id: "del_paul_bis" });
    const autre = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_bis"));
    const r = await b.appeler("propose_triage", tri, { ctx: autre });
    expect(issue(r)).toBe("not_allowed");
    expect(r.outcome).toBe("denied");
  });

  it("refuse un jeton révoqué", async () => {
    const b = await banc();
    b.orqea.revoquerJetons(A.id);
    const r = await b.appeler("propose_triage", tri);
    expect(issue(r)).toBe("unauthorized");
    expect(b.suggestions).toEqual([]);
  });
});

describe("apply_triage (V2)", () => {
  it("n'applique que les gestes délégués ; le reste redescend en suggestion", async () => {
    const b = await banc({ allowedWrites: ["label"] });
    const r = await b.appeler("apply_triage", tri);
    expect(donnees(r)).toEqual({ appliques: 2, suggeres: 2, refuses: 0 });
    expect(ecritures(b.orqea).map((a) => a.path)).toEqual([
      `/api/mcp/tasks/${b.carte.id}/labels`,
      `/api/mcp/tasks/${b.carte.id}/labels`,
    ]);
    expect(b.carte.etiquetteIds).toEqual([201, 202]);
    expect(b.carte.prioriteId).toBeNull();
    expect(b.carte.listId).toBe(LISTES.aTrier);
    const s = b.suggestions[0]!;
    expect(s.etiquettes).toEqual([]);
    expect(s.priorite?.id).toBe(301);
    expect(s.liste?.id).toBe(LISTES.bugs);
  });

  it("journalise chaque geste avec l'état d'avant, annulable 7 jours, et note les révisions produites", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    await b.appeler("apply_triage", tri);
    const entree = b.journal.get("tri_test")!;
    expect(entree.gestes).toEqual([
      { type: "label", cible: 201, avant: null, revisionAvant: 1, revisionApres: 2 },
      { type: "label", cible: 202, avant: null, revisionAvant: 2, revisionApres: 3 },
      { type: "priority", cible: 301, avant: null, revisionAvant: 3, revisionApres: 4 },
      { type: "move_same_board", cible: LISTES.bugs, avant: LISTES.aTrier, revisionAvant: 4, revisionApres: 5 },
    ]);
    expect(entree.annulableJusqua).toBe("2026-12-17T09:00:00.000Z");
    expect(b.revisions).toEqual([2, 3, 4, 5].map((rev) => `${b.carte.id}:${rev}`));
    // Chaque écriture porte la révision attendue (`expected_revision`).
    expect(ecritures(b.orqea).map((a) => a.ifMatch)).toEqual([1, 2, 3, 4]);
  });

  it("chaque écriture apparaît dans l'activité comme « Tamis, pour Paul » (SEC-15)", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    await b.appeler("apply_triage", tri);
    const activite = b.orqea.activite.filter((a) => a.cardId === b.carte.id);
    expect(activite).toHaveLength(4);
    for (const a of activite) {
      expect(a.auteur).toBe("Tamis, pour Paul");
      expect(a.acteur).toEqual({ type: "agent", userId: A.id, agentId: "tamis" });
    }
  });

  it.each([
    ["période d'essai (dry run)", { dryRun: true }, tri],
    ["confiance faible", {}, { ...tri, confidence: "faible" }],
    ["confiance absente", {}, { ...tri, confidence: undefined }],
  ])("%s : rien n'est appliqué, tout est suggéré", async (_cas, options, args) => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"], ...options });
    const r = await b.appeler("apply_triage", args);
    expect(donnees<tamis.ResultatApplication>(r).appliques).toBe(0);
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.suggestions[0]?.propositions.length).toBe(3);
  });

  it("ne remplace jamais sans clic une priorité déjà posée", async () => {
    const b = await banc({ allowedWrites: ["priority"], prioriteInitiale: 303 });
    await b.appeler("apply_triage", { ...tri, labelIds: [], listId: null });
    expect(b.carte.prioriteId).toBe(303);
    expect(b.suggestions[0]?.priorite?.id).toBe(301);
  });

  it("refusé par le registre sans délégation d'écriture (V1) : not_allowed, rien n'est écrit", async () => {
    const b = await banc({ allowedWrites: [] });
    const r = await b.appeler("apply_triage", tri);
    expect(issue(r)).toBe("not_allowed");
    expect(r.outcome).toBe("denied");
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.suggestions).toEqual([]);
  });

  it("refusé en conversation (chat), même avec un jeton du propriétaire", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    const chat = b.orqea.contexte(b.orqea.emettreJeton(A.id));
    const r = await b.appeler("apply_triage", tri, { ctx: chat });
    expect(r.outcome).toBe("denied");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("un geste que la portée donne mais que la délégation d'Orqea n'a plus n'est pas appliqué", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    // Orqea a retiré « move_same_board » entre-temps : la délégation fait foi.
    b.orqea.delegations.get("del_paul_produit")!.allowedWrites.splice(2, 1);
    const ctx = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_produit"));
    await b.appeler("apply_triage", tri, { ctx });
    expect(b.carte.listId).toBe(LISTES.aTrier);
    expect(b.suggestions[0]?.liste?.id).toBe(LISTES.bugs);
  });

  it("s'arrête au premier conflit de révision (la carte a bougé entre-temps)", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    let lectures = 0;
    const client = new OrqeaClient({
      baseUrl: ORIGINE_SIMULEE,
      fetch: async (entree, init) => {
        const reponse = await b.orqea.fetch(entree, init);
        const url = new URL(typeof entree === "string" ? entree : entree instanceof URL ? entree.href : entree.url);
        // Un humain modifie la carte juste après la relecture de Tamis.
        if ((init?.method ?? "GET") === "GET" && url.pathname === `/api/mcp/tasks/${b.carte.id}` && ++lectures === 1) {
          b.carte.revision += 1;
        }
        return reponse;
      },
    });
    const r = await b.appeler("apply_triage", tri, { client });
    expect(donnees<tamis.ResultatApplication>(r).appliques).toBe(0);
    expect(b.etat.compteRendu.conflit).toBe(true);
    expect(b.carte.etiquetteIds).toEqual([]);
  });

  it("A visant une carte de B : not_found, aucune écriture", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"], cardId: 2001 });
    const r = await b.appeler("apply_triage", tri);
    expect(issue(r)).toBe("not_found");
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.orqea.cartes.get(2001)?.etiquetteIds).toEqual([]);
  });

  it("A visant sa propre carte d'un board chiffré : not_found, aucune écriture", async () => {
    const b = await banc({ allowedWrites: ["label"], cardId: 3001 });
    const r = await b.appeler("apply_triage", tri);
    expect(issue(r)).toBe("not_found");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("un second appel est refusé : le tri d'une carte est enregistré une fois", async () => {
    const b = await banc({ allowedWrites: ["label"] });
    await b.appeler("apply_triage", tri);
    const second = await b.appeler("apply_triage", { ...tri, labelIds: [203] });
    expect(second.isError).toBe(true);
    expect(b.carte.etiquetteIds).toEqual([201, 202]);
  });
});

describe("propose_merge (V3)", () => {
  it("propose une fusion par commentaires, sans rien exécuter ni supprimer", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    const r = await b.appeler("propose_merge", { primaryId: 1001, duplicateIds: [b.carte.id], reason: "Même plantage." });
    expect(issue(r)).toBe("ok");
    expect(ecritures(b.orqea)).toEqual([]);
    const s = b.suggestions[0]!;
    expect(s.type).toBe("fusion");
    expect(s.fusion).toEqual({ principaleId: 1001, relieesIds: [b.carte.id] });
    expect(s.propositions.every((p) => p.call.method === "POST" && p.call.path.endsWith("/comments"))).toBe(true);
    expect(s.propositions.every((p) => p.tool === "propose_merge")).toBe(true);
  });

  it.each([
    ["une carte de B", { primaryId: 2001, duplicateIds: ["CARTE"] }],
    ["une carte hors candidats", { primaryId: 1002, duplicateIds: ["CARTE"] }],
    ["sans la carte triée", { primaryId: 1001, duplicateIds: [1012] }],
    ["la principale reliée à elle-même", { primaryId: 1001, duplicateIds: [1001] }],
    ["des ids en texte", { primaryId: "1001", duplicateIds: ["CARTE"] }],
  ])("refuse %s", async (_cas, args) => {
    const b = await banc();
    const brut = { ...args, duplicateIds: args.duplicateIds.map((x) => (x === "CARTE" ? b.carte.id : x)) };
    const r = await b.appeler("propose_merge", brut);
    expect(r.isError).toBe(true);
    expect(b.suggestions).toEqual([]);
  });

  it("une carte de B glissée parmi les candidats est relue : not_found", async () => {
    const b = await banc({ candidats: [2001] });
    const r = await b.appeler("propose_merge", { primaryId: 2001, duplicateIds: [b.carte.id] });
    expect(issue(r)).toBe("not_found");
    expect(b.suggestions).toEqual([]);
  });
});

describe("propose_move_board (V3)", () => {
  it("propose le changement vers un board accessible et non chiffré, sans l'exécuter", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    const r = await b.appeler("propose_move_board", { boardId: BOARDS.compta, reason: "Facture." });
    expect(issue(r)).toBe("ok");
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.carte.boardId).toBe(BOARDS.produit);
    expect(b.suggestions[0]?.boardCible).toEqual({ id: BOARDS.compta, titre: "Compta" });
    expect(b.suggestions[0]?.propositions.map((p) => p.call)).toEqual([
      { method: "PUT", path: `/api/cards/${b.carte.id}`, body: { list_id: LISTES.comptaEntrees } },
    ]);
  });

  it.each([
    ["un board de B", BOARDS.juridique],
    ["un board chiffré", BOARDS.coffre],
    ["le board de la carte", BOARDS.produit],
    ["un board inconnu", 999],
    ["un id en texte", "11"],
  ])("refuse %s : not_found", async (_cas, boardId) => {
    const b = await banc();
    const r = await b.appeler("propose_move_board", { boardId, reason: "x" });
    expect(issue(r)).toBe("not_found");
    expect(b.suggestions).toEqual([]);
  });

  it("refuse un board de routage dont la délégation a été retirée par Orqea", async () => {
    const b = await banc();
    const d = b.orqea.delegations.get("del_paul_produit")!;
    d.boardIds.splice(d.boardIds.indexOf(BOARDS.compta), 1);
    const ctx = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_produit"));
    const r = await b.appeler("propose_move_board", { boardId: BOARDS.compta }, { ctx });
    expect(issue(r)).toBe("not_found");
  });
});

describe("journaux du registre", () => {
  it("ne contiennent ni contenu de carte, ni jeton, ni arguments", async () => {
    const b = await banc({ allowedWrites: ["label"] });
    await b.appeler("apply_triage", { ...tri, reason: "ZORGLUB raison" });
    await b.appeler("propose_merge", { primaryId: 1001, duplicateIds: [b.carte.id], reason: "ZORGLUB fusion" });
    const texte = JSON.stringify(b.logger.entries());
    expect(b.logger.entries().filter((e) => e["event"] === "tool.call")).toHaveLength(2);
    for (const interdit of ["ZORGLUB", "paiement", "iPhone", "pod_d", "Bearer"]) expect(texte).not.toContain(interdit);
  });
});
