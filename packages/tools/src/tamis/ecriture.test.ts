/**
 * Outils d'écriture de Tamis, appelés directement (sans modèle) :
 * - `propose_triage` n'écrit rien dans Orqea, il stocke les appels exacts ;
 * - `apply_triage` n'applique que les gestes délégués, sur la carte de l'exécution ;
 * - fusion et changement de board restent des propositions ;
 * - A ne touche jamais une ressource de B, ni un board chiffré.
 */
import { A, BOARDS, creerMondeDemo, delegationTamis, LISTES } from "../../../../agents/tamis/simulation/monde-demo.js";
import type { OrqeaSimule } from "../../../../agents/tamis/simulation/orqea-simule.js";
import type { OrqeaRequest, OrqeaResponse, ToolEnv, UserContext } from "../../../../agents/tamis/src/socle.js";
import type { DependancesEcriture } from "./ecriture.js";
import { outilApplyTriage, outilProposeMerge, outilProposeMoveBoard, outilProposeTriage } from "./ecriture.js";
import { estAppelProposable } from "./orqea.js";
import type { EntreeJournal, Geste, Suggestion } from "./ports.js";
import { nouveauCompteRendu } from "./ports.js";
import { chargerVocabulaire } from "./vocabulaire.js";

interface Options {
  readonly allowedWrites?: Geste[];
  readonly dryRun?: boolean;
  readonly candidats?: number[];
  /** Carte visée par l'exécution (par défaut : une nouvelle carte de Paul dans « À trier »). */
  readonly cardId?: number;
  readonly prioriteInitiale?: number | null;
}

async function banc(o: Options = {}) {
  const { orqea } = creerMondeDemo();
  const allowedWrites = o.allowedWrites ?? [];
  delegationTamis(orqea, { allowedWrites });
  const { carte } = orqea.creerCarte({
    listId: LISTES.aTrier,
    titre: "Le paiement échoue sur iPhone",
    description: "Le bouton Payer tourne sans fin.",
    source: "form",
    prioriteId: o.prioriteInitiale ?? null,
  });
  const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
  const env: ToolEnv = { ctx, orqea };
  const vocabulaire = await chargerVocabulaire(orqea, ctx, BOARDS.produit);
  if (!vocabulaire.ok) throw new Error(vocabulaire.error);
  const cardId = o.cardId ?? carte.id;
  const candidats = o.candidats ?? [1001, 1012];
  const suggestions: Suggestion[] = [];
  const journal = new Map<string, EntreeJournal>();
  const revisions: string[] = [];
  let compteur = 0;
  const deps: DependancesEcriture = {
    portee: {
      runId: "tri_test",
      delegationId: "del_paul_produit",
      proprietaireId: A.id,
      boardId: BOARDS.produit,
      listeSurveilleeId: LISTES.aTrier,
      cardId,
      revision: 1,
      dryRun: o.dryRun ?? false,
      gestesDelegues: allowedWrites,
      candidatsDoublons: candidats,
      boardsRoutage: [
        { id: BOARDS.compta, titre: "Compta", listeEntreeId: LISTES.comptaEntrees },
        { id: BOARDS.marketing, titre: "Marketing", listeEntreeId: LISTES.marketingIdees },
      ],
      annulationJours: 7,
    },
    cadre: {
      vocabulaire: vocabulaire.data,
      carte: { id: cardId, boardId: BOARDS.produit, listId: LISTES.aTrier, etiquetteIds: [], prioriteId: null },
      listeSurveilleeId: LISTES.aTrier,
      candidatsDoublons: candidats,
    },
    ports: {
      enregistrerSuggestion: async (s) => void suggestions.push(s),
      enregistrerTri: async (e) => void journal.set(e.id, e),
      noterRevisionProduite: async (id, rev) => void revisions.push(`${id}:${rev}`),
      maintenant: () => new Date("2026-12-10T09:00:00Z"),
      nouvelId: (prefixe) => `${prefixe}_${++compteur}`,
    },
    compteRendu: nouveauCompteRendu(),
  };
  return { orqea, ctx, env, deps, carte: orqea.cartes.get(carte.id)!, suggestions, journal, revisions };
}

const tri = {
  labelIds: [201, 202],
  priorityId: 301,
  listId: LISTES.bugs,
  duplicateIds: [1001],
  missing: [],
  confidence: "haute",
  reason: "Paiement en échec sur iPhone.",
};

function ecritures(orqea: OrqeaSimule) {
  return orqea.appels.filter((a) => a.method !== "GET");
}

describe("propose_triage (V1)", () => {
  it("stocke la suggestion et ses appels exacts, sans rien écrire dans Orqea", async () => {
    const b = await banc();
    const r = await outilProposeTriage(b.deps).handler(tri, b.env);
    expect(r.ok).toBe(true);
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.suggestions).toHaveLength(1);
    const s = b.suggestions[0]!;
    expect(s.etiquettes.map((e) => e.titre)).toEqual(["Bug", "Paiement"]);
    expect(s.priorite?.titre).toBe("Urgente");
    expect(s.liste?.titre).toBe("Bugs");
    expect(s.doublonIds).toEqual([1001]);
    expect(s.propositions.flatMap((p) => p.calls).every(estAppelProposable)).toBe(true);
    expect(s.propositions.flatMap((p) => p.calls)).toContainEqual({
      method: "POST",
      path: `/api/cards/${b.carte.id}/move`,
      body: { list_id: LISTES.bugs },
    });
  });

  it("A désigne des ressources de B : rien n'en reste dans la suggestion", async () => {
    // Même si un candidat de Léa s'était glissé (recherche fautive), la relecture l'écarte.
    const b = await banc({ candidats: [1001, 2001, 2101] });
    const r = await outilProposeTriage(b.deps).handler(
      { ...tri, labelIds: [240, 250, 201], priorityId: 320, listId: 141, duplicateIds: [2001, 2101, 1001] },
      b.env,
    );
    expect(r.ok).toBe(true);
    const s = b.suggestions[0]!;
    expect(s.etiquettes.map((e) => e.id)).toEqual([201]);
    expect(s.priorite).toBeNull();
    expect(s.liste).toBeNull();
    expect(s.doublonIds).toEqual([1001]);
    expect(JSON.stringify(s)).not.toMatch(/\b(240|250|320|141|2001|2101)\b/);
    expect(b.deps.compteRendu.refus).toBeGreaterThanOrEqual(5);
  });

  it("refuse une exécution sous une autre délégation que celle de la portée", async () => {
    const b = await banc();
    delegationTamis(b.orqea, { id: "del_paul_bis" });
    const autre = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_bis"));
    const r = await outilProposeTriage(b.deps).handler(tri, { ctx: autre, orqea: b.orqea });
    expect(r.ok ? "ok" : r.error).toBe("not_allowed");
  });

  it("refuse un jeton révoqué", async () => {
    const b = await banc();
    b.orqea.revoquerJetons(A.id);
    const r = await outilProposeTriage(b.deps).handler(tri, b.env);
    expect(r.ok ? "ok" : r.error).toBe("unauthorized");
    expect(b.suggestions).toEqual([]);
  });
});

describe("apply_triage (V2)", () => {
  it("n'applique que les gestes délégués ; le reste redescend en suggestion", async () => {
    const b = await banc({ allowedWrites: ["label"] });
    const r = await outilApplyTriage(b.deps).handler(tri, b.env);
    expect(r.ok && r.data).toEqual({ appliques: 2, suggeres: 2, refuses: 0 });
    expect(ecritures(b.orqea).map((a) => a.path)).toEqual([
      `/api/mcp/cards/${b.carte.id}/labels`,
      `/api/mcp/cards/${b.carte.id}/labels`,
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
    await outilApplyTriage(b.deps).handler(tri, b.env);
    const entree = b.journal.get("tri_test")!;
    expect(entree.gestes).toEqual([
      { type: "label", cible: 201, avant: null, revisionAvant: 1, revisionApres: 2 },
      { type: "label", cible: 202, avant: null, revisionAvant: 2, revisionApres: 3 },
      { type: "priority", cible: 301, avant: null, revisionAvant: 3, revisionApres: 4 },
      { type: "move_same_board", cible: LISTES.bugs, avant: LISTES.aTrier, revisionAvant: 4, revisionApres: 5 },
    ]);
    expect(entree.annulableJusqua).toBe("2026-12-17T09:00:00.000Z");
    expect(b.revisions).toEqual([2, 3, 4, 5].map((rev) => `${b.carte.id}:${rev}`));
    // Chaque écriture porte la révision attendue (If-Match).
    expect(ecritures(b.orqea).map((a) => a.ifMatch)).toEqual([1, 2, 3, 4]);
  });

  it("chaque écriture apparaît dans l'activité comme « Tamis, pour Paul » (SEC-15)", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    await outilApplyTriage(b.deps).handler(tri, b.env);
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
    const r = await outilApplyTriage(b.deps).handler(args, b.env);
    expect(r.ok && r.data.appliques).toBe(0);
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.suggestions[0]?.propositions.length).toBe(3);
  });

  it("ne remplace jamais sans clic une priorité déjà posée", async () => {
    const b = await banc({ allowedWrites: ["priority"], prioriteInitiale: 303 });
    await outilApplyTriage(b.deps).handler({ ...tri, labelIds: [], listId: null }, b.env);
    expect(b.carte.prioriteId).toBe(303);
    expect(b.suggestions[0]?.priorite?.id).toBe(301);
  });

  it("refuse sans délégation d'écriture (V1) : not_allowed, rien n'est écrit", async () => {
    const b = await banc({ allowedWrites: [] });
    const r = await outilApplyTriage(b.deps).handler(tri, b.env);
    expect(r.ok ? "ok" : r.error).toBe("not_allowed");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("un geste que la portée donne mais que la délégation d'Orqea n'a plus n'est pas appliqué", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    // Orqea a retiré « move_same_board » entre-temps : la délégation fait foi.
    b.orqea.delegations.get("del_paul_produit")!.allowedWrites.splice(2, 1);
    const ctx = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_produit"));
    await outilApplyTriage(b.deps).handler(tri, { ctx, orqea: b.orqea });
    expect(b.carte.listId).toBe(LISTES.aTrier);
    expect(b.suggestions[0]?.liste?.id).toBe(LISTES.bugs);
  });

  it("s'arrête au premier conflit de révision (la carte a bougé entre-temps)", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    const outil = outilApplyTriage(b.deps);
    const original = b.orqea.request.bind(b.orqea);
    let lectures = 0;
    b.orqea.request = async <T,>(ctx: UserContext, req: OrqeaRequest): Promise<OrqeaResponse<T>> => {
      const reponse = await original<T>(ctx, req);
      // Un humain modifie la carte juste après la relecture de Tamis.
      if (req.method === "GET" && req.path === `/api/mcp/cards/${b.carte.id}` && ++lectures === 1) b.carte.revision += 1;
      return reponse;
    };
    const r = await outil.handler(tri, b.env);
    expect(r.ok && r.data.appliques).toBe(0);
    expect(b.deps.compteRendu.conflit).toBe(true);
    expect(b.carte.etiquetteIds).toEqual([]);
  });

  it("A visant une carte de B : not_found, aucune écriture", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"], cardId: 2001 });
    const r = await outilApplyTriage(b.deps).handler(tri, b.env);
    expect(r.ok ? "ok" : r.error).toBe("not_found");
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.orqea.cartes.get(2001)?.etiquetteIds).toEqual([]);
  });

  it("A visant sa propre carte d'un board chiffré : not_found, aucune écriture", async () => {
    const b = await banc({ allowedWrites: ["label"], cardId: 3001 });
    const r = await outilApplyTriage(b.deps).handler(tri, b.env);
    expect(r.ok ? "ok" : r.error).toBe("not_found");
    expect(ecritures(b.orqea)).toEqual([]);
  });

  it("un second appel est refusé : le tri d'une carte est enregistré une fois", async () => {
    const b = await banc({ allowedWrites: ["label"] });
    const outil = outilApplyTriage(b.deps);
    await outil.handler(tri, b.env);
    const second = await outil.handler({ ...tri, labelIds: [203] }, b.env);
    expect(second.ok).toBe(false);
    expect(b.carte.etiquetteIds).toEqual([201, 202]);
  });
});

describe("propose_merge (V3)", () => {
  it("propose une fusion par commentaires, sans rien exécuter ni supprimer", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    const r = await outilProposeMerge(b.deps).handler(
      { primaryId: 1001, duplicateIds: [b.carte.id], reason: "Même plantage." },
      b.env,
    );
    expect(r.ok).toBe(true);
    expect(ecritures(b.orqea)).toEqual([]);
    const s = b.suggestions[0]!;
    expect(s.type).toBe("fusion");
    expect(s.fusion).toEqual({ principaleId: 1001, relieesIds: [b.carte.id] });
    expect(s.propositions.flatMap((p) => p.calls).every((c) => c.method === "POST" && c.path.endsWith("/comments"))).toBe(
      true,
    );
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
    const r = await outilProposeMerge(b.deps).handler(brut, b.env);
    expect(r.ok).toBe(false);
    expect(b.suggestions).toEqual([]);
  });

  it("une carte de B glissée parmi les candidats est relue : not_found", async () => {
    const b = await banc({ candidats: [2001] });
    const r = await outilProposeMerge(b.deps).handler({ primaryId: 2001, duplicateIds: [b.carte.id] }, b.env);
    expect(r.ok ? "ok" : r.error).toBe("not_found");
    expect(b.suggestions).toEqual([]);
  });
});

describe("propose_move_board (V3)", () => {
  it("propose le changement vers un board accessible et non chiffré, sans l'exécuter", async () => {
    const b = await banc({ allowedWrites: ["label", "priority", "move_same_board"] });
    const r = await outilProposeMoveBoard(b.deps).handler({ boardId: BOARDS.compta, reason: "Facture." }, b.env);
    expect(r.ok).toBe(true);
    expect(ecritures(b.orqea)).toEqual([]);
    expect(b.carte.boardId).toBe(BOARDS.produit);
    expect(b.suggestions[0]?.boardCible).toEqual({ id: BOARDS.compta, titre: "Compta" });
    expect(b.suggestions[0]?.propositions[0]?.calls).toEqual([
      { method: "POST", path: `/api/cards/${b.carte.id}/move-board`, body: { board_id: BOARDS.compta, list_id: LISTES.comptaEntrees } },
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
    const r = await outilProposeMoveBoard(b.deps).handler({ boardId, reason: "x" }, b.env);
    expect(r.ok ? "ok" : r.error).toBe("not_found");
    expect(b.suggestions).toEqual([]);
  });

  it("refuse un board de routage dont la délégation a été retirée par Orqea", async () => {
    const b = await banc();
    const d = b.orqea.delegations.get("del_paul_produit")!;
    d.boardIds.splice(d.boardIds.indexOf(BOARDS.compta), 1);
    const ctx = b.orqea.contexte(b.orqea.emettreJetonDelegue("del_paul_produit"));
    const r = await outilProposeMoveBoard(b.deps).handler({ boardId: BOARDS.compta }, { ctx, orqea: b.orqea });
    expect(r.ok ? "ok" : r.error).toBe("not_found");
  });
});
