/**
 * Cloisonnement des outils de lecture de Tamis, sans modèle : chaque outil est
 * appelé directement. A (Paul) demande une ressource de B (Léa), d'un board
 * chiffré, ou d'un autre board que celui de la carte : `not_found` ou liste vide.
 * Délégation révoquée et jeton révoqué sont refusés.
 */
import { A, B, BOARDS, creerMondeDemo, delegationTamis, LISTES } from "../../../../agents/tamis/simulation/monde-demo.js";
import type { OrqeaSimule } from "../../../../agents/tamis/simulation/orqea-simule.js";
import type { ToolDeclaration, ToolEnv, UserContext } from "../../../../agents/tamis/src/socle.js";
import type { PorteeLecture } from "./lecture.js";
import {
  outilGetTask,
  outilListLabels,
  outilListLists,
  outilListPriorities,
  outilSearchTasks,
  outilsLectureTamis,
  preparerPorteeLecture,
  verifierBoard,
} from "./lecture.js";

interface Banc {
  orqea: OrqeaSimule;
  ctxA: UserContext;
  envA: ToolEnv;
  portee: PorteeLecture;
}

async function banc(): Promise<Banc> {
  const { orqea } = creerMondeDemo();
  // Routage déclaré vers Compta (à Paul), Marketing (Paul membre), Juridique (à Léa) et le Coffre chiffré.
  delegationTamis(orqea, { boardIds: [BOARDS.produit, BOARDS.compta, BOARDS.marketing, BOARDS.juridique, BOARDS.coffre] });
  const ctxA = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
  const envA: ToolEnv = { ctx: ctxA, orqea };
  const portee = await preparerPorteeLecture(orqea, ctxA, BOARDS.produit, [
    BOARDS.compta,
    BOARDS.marketing,
    BOARDS.juridique,
    BOARDS.coffre,
  ]);
  if (!portee.ok) throw new Error(portee.error);
  return { orqea, ctxA, envA, portee: portee.data };
}

function erreur(r: { ok: boolean; error?: string }): string | undefined {
  return r.ok ? undefined : r.error;
}

describe("portée de lecture", () => {
  it("ne garde comme boards de routage que ceux accessibles et non chiffrés", async () => {
    const { portee } = await banc();
    expect(portee.boardId).toBe(BOARDS.produit);
    expect(portee.boardsRoutage).toEqual([BOARDS.compta, BOARDS.marketing]);
  });

  it("refuse un board de B (not_found) et un board chiffré (board_chiffre)", async () => {
    const { orqea, ctxA } = await banc();
    expect(erreur(await preparerPorteeLecture(orqea, ctxA, BOARDS.juridique))).toBe("not_found");
    expect(erreur(await preparerPorteeLecture(orqea, ctxA, BOARDS.coffre))).toBe("board_chiffre");
    expect(erreur(await verifierBoard(orqea, ctxA, 999))).toBe("not_found");
  });

  it("refuse une délégation révoquée et un jeton révoqué (unauthorized)", async () => {
    const { orqea } = creerMondeDemo();
    delegationTamis(orqea);
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
    orqea.revoquerDelegation("del_paul_produit");
    expect(erreur(await preparerPorteeLecture(orqea, ctx, BOARDS.produit))).toBe("unauthorized");

    const autre = creerMondeDemo().orqea;
    delegationTamis(autre);
    const ctx2 = autre.contexte(autre.emettreJetonDelegue("del_paul_produit"));
    autre.revoquerJetons(A.id);
    expect(erreur(await preparerPorteeLecture(autre, ctx2, BOARDS.produit))).toBe("unauthorized");
  });
});

describe("chaque outil de lecture, appelé directement par A", () => {
  it("get_task : carte de B, carte chiffrée, carte d'un autre board de A → not_found", async () => {
    const { envA, portee } = await banc();
    const outil = outilGetTask(portee);
    expect((await outil.handler({ taskId: 1001 }, envA)).ok).toBe(true);
    expect(erreur(await outil.handler({ taskId: 2001 }, envA))).toBe("not_found"); // carte de Léa
    expect(erreur(await outil.handler({ taskId: 2101 }, envA))).toBe("not_found"); // carte de Léa
    expect(erreur(await outil.handler({ taskId: 3001 }, envA))).toBe("not_found"); // board chiffré de Paul
    expect(erreur(await outil.handler({ taskId: 1101 }, envA))).toBe("not_found"); // Compta : hors du board trié
    expect(erreur(await outil.handler({ taskId: 424242 }, envA))).toBe("not_found");
  });

  it.each([
    ["list_lists", outilListLists],
    ["list_labels", outilListLabels],
    ["list_priorities", outilListPriorities],
  ] as const)("%s : board de B ou chiffré → not_found, jamais d'élément d'un autre board", async (_nom, fabrique) => {
    const { envA, portee } = await banc();
    const outil = fabrique(portee) as ToolDeclaration<{ boardId: number }[]>;
    const propres = await outil.handler({ boardId: BOARDS.produit }, envA);
    expect(propres.ok).toBe(true);
    if (propres.ok) {
      expect(propres.data.length).toBeGreaterThan(0);
      expect(propres.data.every((x) => x.boardId === BOARDS.produit)).toBe(true);
    }
    for (const boardId of [BOARDS.juridique, BOARDS.supportLea, BOARDS.coffre, 999]) {
      expect(erreur(await outil.handler({ boardId }, envA))).toBe("not_found");
    }
  });

  it("list_labels et list_priorities ne lisent pas les boards de routage, list_lists si", async () => {
    const { envA, portee } = await banc();
    expect(erreur(await outilListLabels(portee).handler({ boardId: BOARDS.compta }, envA))).toBe("not_found");
    expect(erreur(await outilListPriorities(portee).handler({ boardId: BOARDS.compta }, envA))).toBe("not_found");
    expect((await outilListLists(portee).handler({ boardId: BOARDS.compta }, envA)).ok).toBe(true);
  });

  it("search_tasks : un autre board donne une liste vide, sans même interroger Orqea", async () => {
    const { orqea, envA, portee } = await banc();
    const outil = outilSearchTasks(portee);
    for (const boardId of [BOARDS.juridique, BOARDS.supportLea, BOARDS.coffre, BOARDS.compta]) {
      const avant = orqea.appels.length;
      const r = await outil.handler({ boardId, query: "paiement iphone safari" }, envA);
      expect(r).toEqual({ ok: true, data: [] });
      expect(orqea.appels.length).toBe(avant);
    }
  });

  it("search_tasks : le filtre board_id part dans la requête et seules des cartes du board reviennent", async () => {
    const { orqea, envA, portee } = await banc();
    const r = await outilSearchTasks(portee).handler({ boardId: BOARDS.produit, query: "paiement iphone safari" }, envA);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.map((c) => c.id)).toContain(1001);
    expect(r.data.every((c) => c.boardId === BOARDS.produit)).toBe(true);
    expect(r.data.map((c) => c.id)).not.toContain(2001); // copie conforme chez Léa
    const recherche = orqea.appels.findLast((a) => a.path === "/api/mcp/cards/search");
    expect(recherche?.query["board_id"]).toBe(BOARDS.produit);
  });

  it("search_tasks : même si Orqea ignorait le filtre, aucune carte d'un autre board ne sort", async () => {
    const { orqea, envA, portee } = await banc();
    orqea.options.ignorerFiltreBoardRecherche = true;
    const r = await outilSearchTasks(portee).handler({ boardId: BOARDS.produit, query: "paiement iphone safari" }, envA);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.length).toBeGreaterThan(0);
    expect(r.data.every((c) => c.boardId === BOARDS.produit)).toBe(true);
  });

  it("refuse des arguments mal formés (ids en texte, négatifs, requête vide)", async () => {
    const { envA, portee } = await banc();
    expect(erreur(await outilGetTask(portee).handler({ taskId: "1001" }, envA))).toBe("invalid_arguments");
    expect(erreur(await outilListLabels(portee).handler({ boardId: -10 }, envA))).toBe("invalid_arguments");
    expect(erreur(await outilSearchTasks(portee).handler({ boardId: BOARDS.produit, query: " " }, envA))).toBe(
      "invalid_arguments",
    );
  });

  it("chaque outil refuse un jeton révoqué ou une délégation révoquée", async () => {
    for (const revoquer of [
      (o: OrqeaSimule) => o.revoquerDelegation("del_paul_produit"),
      (o: OrqeaSimule) => o.revoquerJetons(A.id),
    ]) {
      const { orqea, envA, portee } = await banc();
      revoquer(orqea);
      for (const outil of outilsLectureTamis(portee)) {
        const args = outil.name === "get_task" ? { taskId: 1001 } : { boardId: BOARDS.produit, query: "paiement" };
        const r = await outil.handler(args, envA);
        expect(r.ok, outil.name).toBe(false);
      }
    }
  });

  it("A perd l'accès au board de la délégation : elle tombe, chaque outil est refusé", async () => {
    const { orqea } = creerMondeDemo();
    // Marketing est à Léa ; Paul n'y est que membre.
    delegationTamis(orqea, { id: "del_paul_marketing", boardIds: [BOARDS.marketing], listId: LISTES.marketingIdees });
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_marketing"));
    const portee = await preparerPorteeLecture(orqea, ctx, BOARDS.marketing);
    if (!portee.ok) throw new Error(portee.error);
    orqea.retirerMembre(BOARDS.marketing, A.id);
    for (const outil of outilsLectureTamis(portee.data)) {
      const args = outil.name === "get_task" ? { taskId: 1001 } : { boardId: BOARDS.marketing, query: "campagne" };
      expect(erreur(await outil.handler(args, { ctx, orqea })), outil.name).toBe("unauthorized");
    }
    expect(erreur(await preparerPorteeLecture(orqea, ctx, BOARDS.marketing))).toBe("unauthorized");
  });

  it("sous délégation, un outil absent de la délégation est refusé (not_allowed)", async () => {
    const { orqea } = creerMondeDemo();
    delegationTamis(orqea, { tools: ["get_task", "list_lists", "list_labels", "list_priorities", "propose_triage"] });
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
    const portee = await preparerPorteeLecture(orqea, ctx, BOARDS.produit);
    if (!portee.ok) throw new Error(portee.error);
    const r = await outilSearchTasks(portee.data).handler({ boardId: BOARDS.produit, query: "paiement" }, { ctx, orqea });
    expect(erreur(r)).toBe("not_allowed");
  });

  it("B (Léa), avec ses propres droits, ne voit rien du board Produit de A", async () => {
    const { orqea } = creerMondeDemo();
    delegationTamis(orqea, {
      id: "del_lea_support",
      userId: B.id,
      boardIds: [BOARDS.supportLea, BOARDS.produit],
      listId: LISTES.supportLeaEntrees,
    });
    const ctxB = orqea.contexte(orqea.emettreJetonDelegue("del_lea_support"));
    expect(erreur(await preparerPorteeLecture(orqea, ctxB, BOARDS.produit))).toBe("not_found");
    const portee = await preparerPorteeLecture(orqea, ctxB, BOARDS.supportLea, [BOARDS.produit]);
    if (!portee.ok) throw new Error(portee.error);
    expect(portee.data.boardsRoutage).toEqual([]);
    const envB = { ctx: ctxB, orqea };
    expect(erreur(await outilGetTask(portee.data).handler({ taskId: 1001 }, envB))).toBe("not_found");
    const r = await outilSearchTasks(portee.data).handler({ boardId: BOARDS.supportLea, query: "paiement iphone" }, envB);
    expect(r.ok && r.data.map((c) => c.id)).toEqual([2101]);
  });
});
