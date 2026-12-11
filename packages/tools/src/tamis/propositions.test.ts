/**
 * Propositions : les appels exacts que le front exécutera sur « Accepter ».
 * Aucun appel hors des formes autorisées, aucune suppression, aucun texte du
 * modèle ni de la carte dans un appel.
 */
import { APPELS_PROPOSABLES, estAppelProposable } from "./orqea.js";
import type { GesteApplique } from "./ports.js";
import {
  appelsAnnulation,
  propositionAnnulation,
  propositionChangementBoard,
  propositionCommentaireManquants,
  propositionEtiquettes,
  propositionFusion,
  propositionListe,
  propositionPriorite,
  texteManquants,
} from "./propositions.js";

let n = 0;
const nouvelId = (prefixe: string) => `${prefixe}_${++n}`;

describe("formes d'appels proposables", () => {
  it.each([
    ["DELETE", "/api/cards/12"],
    ["POST", "/api/cards/12/archive"],
    ["DELETE", "/api/boards/10"],
    ["POST", "/api/mcp/cards/12/labels"],
    ["GET", "/api/cards/12"],
    ["POST", "/api/orqea_api"],
    ["POST", "/api/cards/12/labels/../../admin"],
  ])("refuse %s %s", (method, path) => {
    expect(estAppelProposable({ method, path })).toBe(false);
  });

  it("aucune forme autorisée ne supprime ni n'archive une carte", () => {
    for (const forme of APPELS_PROPOSABLES) {
      if (forme.method === "DELETE") expect(forme.motif.source).toContain("labels");
      expect(forme.motif.source).not.toMatch(/archive|delete/i);
    }
  });

  it("une proposition hors forme est refusée à la construction", () => {
    expect(() => propositionAnnulation(nouvelId, [{ method: "DELETE", path: "/api/cards/12" }])).toThrow();
  });
});

describe("propositions de tri", () => {
  it("étiquettes, priorité, liste : un appel exact par geste", () => {
    const e = propositionEtiquettes(nouvelId, 12, [
      { id: 201, boardId: 10, titre: "Bug" },
      { id: 202, boardId: 10, titre: "Paiement" },
    ]);
    expect(e.calls).toEqual([
      { method: "POST", path: "/api/cards/12/labels", body: { label_id: 201 } },
      { method: "POST", path: "/api/cards/12/labels", body: { label_id: 202 } },
    ]);
    expect(e.summary).toBe("Ajouter les étiquettes « Bug », « Paiement »");
    expect(propositionPriorite(nouvelId, 12, { id: 301, boardId: 10, titre: "Urgente", rang: 1 }).calls).toEqual([
      { method: "PUT", path: "/api/cards/12", body: { priority_id: 301 } },
    ]);
    expect(propositionListe(nouvelId, 12, { id: 101, boardId: 10, titre: "Bugs", position: 2 }).calls).toEqual([
      { method: "POST", path: "/api/cards/12/move", body: { list_id: 101 } },
    ]);
  });

  it("le commentaire d'informations manquantes est un texte fixe du code", () => {
    expect(texteManquants(["etapes_reproduction", "environnement"])).toBe(
      "Pour traiter ce signalement, il manque les étapes pour reproduire le problème et l'appareil, " +
        "le navigateur ou la version utilisés. (Commentaire proposé par Tamis)",
    );
    const p = propositionCommentaireManquants(nouvelId, 12, ["message_erreur"]);
    expect(p.calls[0]?.path).toBe("/api/cards/12/comments");
  });

  it("la fusion relie par commentaires, sans suppression ni archivage", () => {
    const p = propositionFusion(nouvelId, 1001, [12, 13]);
    expect(p.calls.every((c) => c.method === "POST" && c.path.endsWith("/comments"))).toBe(true);
    expect(p.calls.map((c) => c.path)).toEqual([
      "/api/cards/12/comments",
      "/api/cards/13/comments",
      "/api/cards/1001/comments",
    ]);
  });

  it("le changement de board vise un board et sa liste d'entrée", () => {
    const p = propositionChangementBoard(nouvelId, 12, { id: 11, titre: "Compta" }, 110);
    expect(p.calls).toEqual([{ method: "POST", path: "/api/cards/12/move-board", body: { board_id: 11, list_id: 110 } }]);
  });

  it("une proposition est figée", () => {
    const p = propositionListe(nouvelId, 12, { id: 101, boardId: 10, titre: "Bugs", position: 2 });
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.calls)).toBe(true);
  });
});

describe("annulation", () => {
  const gestes: GesteApplique[] = [
    { type: "label", cible: 201, avant: null, revisionAvant: 1, revisionApres: 2 },
    { type: "priority", cible: 301, avant: null, revisionAvant: 2, revisionApres: 3 },
    { type: "move_same_board", cible: 101, avant: 100, revisionAvant: 3, revisionApres: 4 },
  ];

  it("défait les gestes dans l'ordre inverse", () => {
    const { calls, ignores } = appelsAnnulation({ id: 12, listId: 101, prioriteId: 301, etiquetteIds: [201] }, gestes);
    expect(ignores).toEqual([]);
    expect(calls).toEqual([
      { method: "POST", path: "/api/cards/12/move", body: { list_id: 100 } },
      { method: "PUT", path: "/api/cards/12", body: { priority_id: null } },
      { method: "DELETE", path: "/api/cards/12/labels/201" },
    ]);
  });

  it("ne défait pas un geste modifié depuis par un humain", () => {
    const { calls, ignores } = appelsAnnulation({ id: 12, listId: 106, prioriteId: 302, etiquetteIds: [201] }, gestes);
    expect(calls).toEqual([{ method: "DELETE", path: "/api/cards/12/labels/201" }]);
    expect(ignores.map((g) => g.type)).toEqual(["move_same_board", "priority"]);
  });
});
