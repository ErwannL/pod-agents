/**
 * Routes de Tamis appelées par le front avec le jeton de l'utilisateur connecté :
 * bandeau de la carte, Accepter / Ignorer, annulation pendant 7 jours, journal,
 * état de la liste, activation. Ce que B ne voit pas dans Orqea donne 404 (SEC-05).
 */
import type { UserContext } from "@pod/core";
import type { Proposal } from "@pod/proposals";
import { describe, expect, it } from "vitest";
import type { AgentRouteResponse } from "../src/socle.ts";
import { nouvelleCarte, trieur } from "./aides.ts";
import { creerEnvironnement, type Environnement } from "./simulation/environnement.ts";
import { A, B, BOARDS, delegationTamis, LISTES } from "./simulation/monde-demo.ts";

const TOUS_LES_GESTES = ["label", "priority", "move_same_board"];

/** Appelle une route de Tamis comme la passerelle : méthode, chemin relatif à `/agents/tamis`. */
async function appeler(
  env: Environnement,
  ctx: UserContext,
  method: "GET" | "POST",
  chemin: string,
  body?: unknown,
): Promise<AgentRouteResponse> {
  const [cheminSeul, requete = ""] = chemin.split("?");
  const segments = (cheminSeul ?? "").split("/");
  for (const route of env.tamis.routes ?? []) {
    if (route.method !== method) continue;
    const motif = route.path.split("/");
    if (motif.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const correspond = motif.every((m, i) => {
      if (m.startsWith(":")) return (params[m.slice(1)] = segments[i] ?? "") !== "";
      return m === segments[i];
    });
    if (!correspond) continue;
    const query = Object.fromEntries(new URLSearchParams(requete));
    return route.handler({ ctx, params, query, ...(body !== undefined ? { body } : {}) });
  }
  throw new Error(`Route inconnue : ${method} ${chemin}`);
}

/** Le front exécute chaque proposition (un appel chacune) avec la session de l'utilisateur. */
async function executer(env: Environnement, ctx: UserContext, propositions: readonly Proposal[]) {
  for (const p of propositions) expect((await env.orqea.executerAppel(ctx, p.call)).ok, p.summary).toBe(true);
}

async function triApplique() {
  const env = creerEnvironnement({ modele: trieur() });
  delegationTamis(env.orqea, { allowedWrites: TOUS_LES_GESTES, options: { "tamis.passer_essai": true } });
  const { carte, evenement } = nouvelleCarte(env);
  const issue = await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
  if (issue.statut !== "trie") throw new Error(issue.statut);
  return { env, carte, triId: issue.triId, paul: env.ctxUtilisateur(A.id), lea: env.ctxUtilisateur(B.id) };
}

describe("bandeau de la carte : « Tamis suggère… Accepter / Ignorer »", () => {
  it("Accepter : le front exécute les appels exacts, puis la décision est notée une fois", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    const { carte, evenement } = nouvelleCarte(env);
    await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    const paul = env.ctxUtilisateur(A.id);

    const bandeau = await appeler(env, paul, "GET", `/cartes/${carte.id}/suggestions`);
    expect(bandeau.status).toBe(200);
    const { suggestions, triApplique } = bandeau.body as { suggestions: { id: string; propositions: Proposal[] }[]; triApplique: unknown };
    expect(triApplique).toBeNull();
    expect(suggestions).toHaveLength(1);
    await executer(env, paul, suggestions[0]!.propositions);
    expect(carte.listId).toBe(LISTES.bugs);
    // Écrit par le front avec la session : c'est Paul qui a accepté.
    expect(env.orqea.activite.filter((a) => a.cardId === carte.id).every((a) => a.auteur === "Paul Martin")).toBe(true);

    const decision = await appeler(env, paul, "POST", `/suggestions/${suggestions[0]!.id}/decision`, { decision: "acceptee" });
    expect(decision.status).toBe(200);
    expect(decision.body).toMatchObject({ statut: "acceptee" });
    expect((await appeler(env, paul, "POST", `/suggestions/${suggestions[0]!.id}/decision`, { decision: "ignoree" })).status).toBe(409);
    // Une suggestion décidée n'est plus affichée.
    expect(((await appeler(env, paul, "GET", `/cartes/${carte.id}/suggestions`)).body as { suggestions: unknown[] }).suggestions).toEqual([]);
  });

  it("Ignorer : rien n'est écrit dans Orqea", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    const { carte, evenement } = nouvelleCarte(env);
    await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    const [s] = await env.stockage.suggestions.parCarte(carte.id);
    const r = await appeler(env, env.ctxUtilisateur(A.id), "POST", `/suggestions/${s!.id}/decision`, { decision: "ignoree" });
    expect(r.status).toBe(200);
    expect(env.orqea.appels.filter((a) => a.method !== "GET")).toEqual([]);
    expect((await appeler(env, env.ctxUtilisateur(A.id), "POST", `/suggestions/${s!.id}/decision`, { decision: "oui" })).status).toBe(400);
  });

  it("B ne voit ni les suggestions ni le tri d'une carte de A, et ne peut pas décider : 404", async () => {
    const { env, carte, lea } = await triApplique();
    const s = await env.stockage.suggestions.parCarte(carte.id);
    expect((await appeler(env, lea, "GET", `/cartes/${carte.id}/suggestions`)).status).toBe(404);
    for (const suggestion of s) {
      expect((await appeler(env, lea, "POST", `/suggestions/${suggestion.id}/decision`, { decision: "acceptee" })).status).toBe(404);
    }
    expect((await appeler(env, lea, "GET", `/cartes/abc/suggestions`)).status).toBe(404);
    expect((await appeler(env, lea, "GET", `/cartes/999999/suggestions`)).status).toBe(404);
  });
});

describe("« Rangé par Tamis · Annuler » pendant 7 jours", () => {
  it("annule un tri appliqué : appels inverses exécutés par le front, puis notés au journal", async () => {
    const { env, carte, triId, paul } = await triApplique();
    expect(carte.listId).toBe(LISTES.bugs);
    const bandeau = await appeler(env, paul, "GET", `/cartes/${carte.id}/suggestions`);
    expect(bandeau.body).toMatchObject({ triApplique: { id: triId, annulableJusqua: "2026-12-17T09:00:00.000Z" } });

    env.horloge.avancerJours(6);
    const plan = await appeler(env, paul, "GET", `/tris/${triId}/annulation`);
    expect(plan.status).toBe(200);
    const { proposition, gestesIgnores } = plan.body as { proposition: Proposal; gestesIgnores: number };
    expect(gestesIgnores).toBe(0);
    // Une seule proposition du socle, une seule transaction, sans DELETE.
    expect(proposition).toMatchObject({ agentId: "tamis", call: { method: "POST", path: "/api/cards/bulk" } });
    expect(proposition.expiresAt).toBe("2026-12-17T09:00:00.000Z");
    await executer(env, paul, [proposition]);
    expect(carte).toMatchObject({ listId: LISTES.aTrier, prioriteId: null, etiquetteIds: [] });

    const confirme = await appeler(env, paul, "POST", `/tris/${triId}/annulation`);
    expect(confirme.status).toBe(200);
    expect(confirme.body).toMatchObject({ annuleeLe: env.horloge.now().toISOString() });
    expect((await appeler(env, paul, "GET", `/tris/${triId}/annulation`)).status).toBe(409);
    expect((await appeler(env, paul, "POST", `/tris/${triId}/annulation`)).status).toBe(409);
  });

  it("refuse l'annulation après 7 jours (410)", async () => {
    const { env, triId, paul } = await triApplique();
    env.horloge.avancerJours(7);
    env.horloge.avancer(60_000);
    const r = await appeler(env, paul, "GET", `/tris/${triId}/annulation`);
    expect(r).toMatchObject({ status: 410, body: { erreur: "delai_depasse" } });
  });

  it("ne défait pas ce qu'un humain a modifié depuis", async () => {
    const { env, carte, triId, paul } = await triApplique();
    const deplacement = { card_ids: [carte.id], operations: [{ type: "move", list_id: LISTES.enCours, placement: "top" }] };
    expect((await env.orqea.executerAppel(paul, { method: "POST", path: "/api/cards/bulk", body: deplacement })).ok).toBe(true);
    const plan = await appeler(env, paul, "GET", `/tris/${triId}/annulation`);
    const { proposition, gestesIgnores } = plan.body as { proposition: Proposal; gestesIgnores: number };
    expect(gestesIgnores).toBe(1);
    const operations = (proposition.call.body as { operations: { type: string }[] }).operations;
    expect(operations.map((o) => o.type)).toEqual(["priority.set", "labels.remove"]);
    await executer(env, paul, [proposition]);
    expect(carte).toMatchObject({ listId: LISTES.enCours, prioriteId: null, etiquetteIds: [] });
  });

  it("B ne peut ni préparer ni confirmer l'annulation d'un tri de A : 404", async () => {
    const { env, triId, lea } = await triApplique();
    expect((await appeler(env, lea, "GET", `/tris/${triId}/annulation`)).status).toBe(404);
    expect((await appeler(env, lea, "POST", `/tris/${triId}/annulation`)).status).toBe(404);
    expect((await appeler(env, lea, "GET", `/tris/inconnu/annulation`)).status).toBe(404);
  });
});

describe("réglages de la liste", () => {
  it("journal des tris, résumé et état : visibles de qui voit la liste, 404 sinon", async () => {
    const { env, triId, paul, lea } = await triApplique();
    const base = `/boards/${BOARDS.produit}/listes/${LISTES.aTrier}`;
    const journal = await appeler(env, paul, "GET", `${base}/journal`);
    expect(journal.status).toBe(200);
    expect((journal.body as { tris: { id: string }[] }).tris.map((t) => t.id)).toEqual([triId]);
    expect((await appeler(env, paul, "GET", `${base}/resume?jour=2026-12-10`)).body).toMatchObject({ triees: 1, appliquees: 1 });
    expect((await appeler(env, paul, "GET", `${base}/etat`)).status).toBe(200);
    for (const suffixe of ["journal", "resume", "etat"]) {
      expect((await appeler(env, lea, "GET", `${base}/${suffixe}`)).status, suffixe).toBe(404);
    }
    // Une liste d'un autre board sous le board Produit : 404.
    expect((await appeler(env, paul, "GET", `/boards/${BOARDS.produit}/listes/${LISTES.comptaEntrees}/journal`)).status).toBe(404);
    // Le board de Léa, demandé par Paul : 404.
    expect((await appeler(env, paul, "GET", `/boards/${BOARDS.juridique}/listes/${LISTES.juridiqueATrier}/journal`)).status).toBe(404);
  });

  it("état de la période d'essai : dates et taux d'accord mesuré", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea, { allowedWrites: TOUS_LES_GESTES });
    const paul = env.ctxUtilisateur(A.id);
    for (let i = 0; i < 4; i += 1) {
      const { evenement } = nouvelleCarte(env, { titre: `Paiement refusé ${i}` });
      await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    }
    const suggestions = await env.stockage.suggestions.parListe(LISTES.aTrier);
    const decisions = ["acceptee", "acceptee", "acceptee", "ignoree"];
    for (const [i, s] of suggestions.entries()) {
      await appeler(env, paul, "POST", `/suggestions/${s.id}/decision`, { decision: decisions[i] });
    }
    const etat = await appeler(env, paul, "GET", `/boards/${BOARDS.produit}/listes/${LISTES.aTrier}/etat`);
    expect(etat.body).toMatchObject({
      enAttente: 0,
      suspendue: null,
      essai: {
        debut: "2026-12-10T09:00:00.000Z",
        fin: "2026-12-17T09:00:00.000Z",
        decidees: 4,
        acceptees: 3,
        taux: 0.75,
      },
    });
  });

  it("activation : refusée sur un board chiffré, 404 sur un board de B", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    const paul = env.ctxUtilisateur(A.id);
    expect((await appeler(env, paul, "GET", `/boards/${BOARDS.produit}/activable`)).body).toEqual({ activable: true });
    expect((await appeler(env, paul, "GET", `/boards/${BOARDS.coffre}/activable`)).body).toMatchObject({
      activable: false,
      raison: "board_chiffre",
    });
    expect((await appeler(env, paul, "GET", `/boards/${BOARDS.juridique}/activable`)).status).toBe(404);
  });
});
