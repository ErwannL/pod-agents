/**
 * Cloisonnement des lectures de Tamis, sans modèle. Tamis n'expose aucun outil de
 * lecture au modèle : le code lit la carte, le vocabulaire et les candidats doublons
 * avec le lecteur GET du socle (`OrqeaReader`), borné à une `PorteeLecture`.
 * A (Paul) demande une ressource de B (Léa), d'un board chiffré, ou d'un autre board
 * que celui de la carte : `not_found` ou liste vide. Délégation et jeton révoqués
 * sont refusés.
 */
import type { OrqeaReader, UserContext } from "@pod/core";
import { tamis } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { A, B, BOARDS, creerMondeDemo, delegationTamis, LISTES } from "../simulation/monde-demo.ts";
import type { OrqeaSimule } from "../simulation/orqea-simule.ts";

interface Banc {
  orqea: OrqeaSimule;
  ctxA: UserContext;
  lecteur: OrqeaReader;
  portee: tamis.PorteeLecture;
}

async function banc(): Promise<Banc> {
  const { orqea } = creerMondeDemo();
  // Routage déclaré vers Compta (à Paul), Marketing (Paul membre), Juridique (à Léa) et le Coffre chiffré.
  delegationTamis(orqea, { boardIds: [BOARDS.produit, BOARDS.compta, BOARDS.marketing, BOARDS.juridique, BOARDS.coffre] });
  const ctxA = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
  const lecteur = orqea.client().reader(ctxA);
  const portee = await tamis.preparerPorteeLecture(lecteur, BOARDS.produit, [
    BOARDS.compta,
    BOARDS.marketing,
    BOARDS.juridique,
    BOARDS.coffre,
  ]);
  if (!portee.ok) throw new Error(portee.error);
  return { orqea, ctxA, lecteur, portee: portee.data };
}

function erreur(r: { ok: boolean; error?: string }): string | undefined {
  return r.ok ? undefined : r.error;
}

/** Les lectures de la portée, comme le pipeline les fait (carte, vocabulaire, doublons). */
function lectures(portee: tamis.PorteeLecture, lecteur: OrqeaReader, boardId: number) {
  return [
    ["carte", () => tamis.lireCarteDansPortee(portee, lecteur, 1001)],
    ["listes", () => tamis.lireListesDansPortee(portee, lecteur, boardId)],
    ["etiquettes", () => tamis.lireEtiquettesDansPortee(portee, lecteur, boardId)],
    ["priorites", () => tamis.lirePrioritesDansPortee(portee, lecteur, boardId)],
    ["doublons", () => tamis.chercherDoublons(portee, lecteur, "paiement campagne")],
  ] as const;
}

describe("portée de lecture", () => {
  it("ne garde comme boards de routage que ceux accessibles et non chiffrés", async () => {
    const { portee } = await banc();
    expect(portee.boardId).toBe(BOARDS.produit);
    expect(portee.boardsRoutage).toEqual([BOARDS.compta, BOARDS.marketing]);
    expect(Object.isFrozen(portee)).toBe(true);
  });

  it("refuse un board de B (not_found) et un board chiffré (board_chiffre)", async () => {
    const { lecteur } = await banc();
    expect(erreur(await tamis.preparerPorteeLecture(lecteur, BOARDS.juridique))).toBe("not_found");
    expect(erreur(await tamis.preparerPorteeLecture(lecteur, BOARDS.coffre))).toBe("board_chiffre");
    expect(erreur(await tamis.verifierBoard(lecteur, 999))).toBe("not_found");
  });

  it("refuse une délégation révoquée et un jeton révoqué (unauthorized)", async () => {
    const { orqea } = creerMondeDemo();
    delegationTamis(orqea);
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_produit"));
    orqea.revoquerDelegation("del_paul_produit");
    expect(erreur(await tamis.preparerPorteeLecture(orqea.client().reader(ctx), BOARDS.produit))).toBe("unauthorized");

    const autre = creerMondeDemo().orqea;
    delegationTamis(autre);
    const ctx2 = autre.contexte(autre.emettreJetonDelegue("del_paul_produit"));
    autre.revoquerJetons(A.id);
    expect(erreur(await tamis.preparerPorteeLecture(autre.client().reader(ctx2), BOARDS.produit))).toBe("unauthorized");
  });

  it("la seule lecture sans board (listBoards) ne rend que les boards demandés", async () => {
    // Un Orqea qui rendrait tous les boards, même ceux d'autres utilisateurs : rien d'autre ne sort.
    const lecteur: OrqeaReader = {
      get: async <T,>() =>
        ({
          boards: [
            { id: BOARDS.produit, title: "Produit", encrypted: false },
            { id: BOARDS.juridique, title: "Juridique (Léa)", encrypted: false },
            { id: BOARDS.coffre, title: null, encrypted: true },
            { id: BOARDS.compta, title: "Compta", encrypted: false },
          ],
        }) as T,
    };
    const lus = await tamis.lireBoardsParmi(lecteur, [BOARDS.produit, BOARDS.compta, BOARDS.produit]);
    expect(lus.ok && lus.data.map((b) => b.id)).toEqual([BOARDS.produit, BOARDS.compta]);
    expect(JSON.stringify(lus)).not.toContain("Juridique");
    expect(await tamis.lireBoardsParmi(lecteur, [])).toEqual({ ok: true, data: [] });
    expect(erreur(await tamis.lireBoard(lecteur, BOARDS.supportLea))).toBe("not_found");
  });

  it("une panne d'Orqea donne unavailable, jamais une portée vide", async () => {
    const { orqea, lecteur } = await banc();
    orqea.options.indisponible = true;
    expect(erreur(await tamis.preparerPorteeLecture(lecteur, BOARDS.produit))).toBe("unavailable");
  });
});

describe("chaque lecture, faite par A dans sa portée", () => {
  it("carte : carte de B, carte chiffrée, carte d'un autre board de A → not_found", async () => {
    const { lecteur, portee } = await banc();
    expect((await tamis.lireCarteDansPortee(portee, lecteur, 1001)).ok).toBe(true);
    expect(erreur(await tamis.lireCarteDansPortee(portee, lecteur, 2001))).toBe("not_found"); // carte de Léa
    expect(erreur(await tamis.lireCarteDansPortee(portee, lecteur, 2101))).toBe("not_found"); // carte de Léa
    expect(erreur(await tamis.lireCarteDansPortee(portee, lecteur, 3001))).toBe("not_found"); // board chiffré de Paul
    expect(erreur(await tamis.lireCarteDansPortee(portee, lecteur, 1101))).toBe("not_found"); // Compta : hors du board trié
    expect(erreur(await tamis.lireCarteDansPortee(portee, lecteur, 424242))).toBe("not_found");
  });

  it("la carte lue porte sa révision et son auteur (ids en texte, comme le socle)", async () => {
    const { lecteur, portee } = await banc();
    const carte = await tamis.lireCarteDansPortee(portee, lecteur, 1001);
    if (!carte.ok) throw new Error(carte.error);
    expect(carte.data.boardId).toBe(BOARDS.produit);
    expect(Number.isInteger(carte.data.revision)).toBe(true);
    expect(carte.data.auteur === null || typeof carte.data.auteur.type === "string").toBe(true);
  });

  it.each([
    ["listes", tamis.lireListesDansPortee],
    ["étiquettes", tamis.lireEtiquettesDansPortee],
    ["priorités", tamis.lirePrioritesDansPortee],
  ] as const)("%s : board de B ou chiffré → not_found, jamais d'élément d'un autre board", async (_nom, lire) => {
    const { orqea, lecteur, portee } = await banc();
    const propres = await lire(portee, lecteur, BOARDS.produit);
    expect(propres.ok).toBe(true);
    if (propres.ok) {
      expect(propres.data.length).toBeGreaterThan(0);
      expect(propres.data.every((x) => x.boardId === BOARDS.produit)).toBe(true);
    }
    for (const boardId of [BOARDS.juridique, BOARDS.supportLea, BOARDS.coffre, 999]) {
      const avant = orqea.appels.length;
      expect(erreur(await lire(portee, lecteur, boardId))).toBe("not_found");
      // Hors portée : refusé avant même d'interroger Orqea.
      expect(orqea.appels.length).toBe(avant);
    }
  });

  it("étiquettes et priorités ne lisent pas les boards de routage, les listes si", async () => {
    const { lecteur, portee } = await banc();
    expect(erreur(await tamis.lireEtiquettesDansPortee(portee, lecteur, BOARDS.compta))).toBe("not_found");
    expect(erreur(await tamis.lirePrioritesDansPortee(portee, lecteur, BOARDS.compta))).toBe("not_found");
    expect((await tamis.lireListesDansPortee(portee, lecteur, BOARDS.compta)).ok).toBe(true);
  });

  it("doublons : le filtre board_id part dans la requête et seules des cartes du board reviennent", async () => {
    const { orqea, lecteur, portee } = await banc();
    const r = await tamis.chercherDoublons(portee, lecteur, "paiement iphone safari");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.map((c) => c.id)).toContain(1001);
    expect(r.data.every((c) => c.boardId === BOARDS.produit)).toBe(true);
    expect(r.data.map((c) => c.id)).not.toContain(2001); // copie conforme chez Léa
    expect(r.data.length).toBeLessThanOrEqual(tamis.RECHERCHE_MAX);
    const recherche = orqea.appels.findLast((a) => a.path === "/api/mcp/search");
    expect(recherche?.query["board_id"]).toBe(String(BOARDS.produit));
    expect(Number(recherche?.query["limit"])).toBe(tamis.RECHERCHE_MAX);
  });

  it("doublons : même si Orqea ignorait le filtre, aucune carte d'un autre board ne sort", async () => {
    const { orqea, lecteur, portee } = await banc();
    orqea.options.ignorerFiltreBoardRecherche = true;
    const r = await tamis.chercherDoublons(portee, lecteur, "paiement iphone safari");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.length).toBeGreaterThan(0);
    expect(r.data.every((c) => c.boardId === BOARDS.produit)).toBe(true);
  });

  it("doublons : une requête vide ne part pas chez Orqea", async () => {
    const { orqea, lecteur, portee } = await banc();
    const avant = orqea.appels.length;
    expect(await tamis.chercherDoublons(portee, lecteur, " ")).toEqual({ ok: true, data: [] });
    expect(orqea.appels.length).toBe(avant);
  });

  it("chaque lecture refuse un jeton révoqué ou une délégation révoquée", async () => {
    for (const revoquer of [
      (o: OrqeaSimule) => o.revoquerDelegation("del_paul_produit"),
      (o: OrqeaSimule) => o.revoquerJetons(A.id),
    ]) {
      const { orqea, lecteur, portee } = await banc();
      revoquer(orqea);
      for (const [nom, lire] of lectures(portee, lecteur, BOARDS.produit)) {
        expect(erreur(await lire()), nom).toBe("unauthorized");
      }
    }
  });

  it("A perd l'accès au board de la délégation : elle tombe, chaque lecture est refusée", async () => {
    const { orqea } = creerMondeDemo();
    // Marketing est à Léa ; Paul n'y est que membre.
    delegationTamis(orqea, { id: "del_paul_marketing", boardIds: [BOARDS.marketing], listId: LISTES.marketingIdees });
    const ctx = orqea.contexte(orqea.emettreJetonDelegue("del_paul_marketing"));
    const lecteur = orqea.client().reader(ctx);
    const portee = await tamis.preparerPorteeLecture(lecteur, BOARDS.marketing);
    if (!portee.ok) throw new Error(portee.error);
    orqea.retirerMembre(BOARDS.marketing, A.id);
    for (const [nom, lire] of lectures(portee.data, lecteur, BOARDS.marketing)) {
      expect(erreur(await lire()), nom).toBe("unauthorized");
    }
    expect(erreur(await tamis.preparerPorteeLecture(lecteur, BOARDS.marketing))).toBe("unauthorized");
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
    const lecteurB = orqea.client().reader(ctxB);
    expect(erreur(await tamis.preparerPorteeLecture(lecteurB, BOARDS.produit))).toBe("not_found");
    const portee = await tamis.preparerPorteeLecture(lecteurB, BOARDS.supportLea, [BOARDS.produit]);
    if (!portee.ok) throw new Error(portee.error);
    expect(portee.data.boardsRoutage).toEqual([]);
    expect(erreur(await tamis.lireCarteDansPortee(portee.data, lecteurB, 1001))).toBe("not_found");
    const r = await tamis.chercherDoublons(portee.data, lecteurB, "paiement iphone");
    expect(r.ok && r.data.map((c) => c.id)).toEqual([2101]);
  });
});
