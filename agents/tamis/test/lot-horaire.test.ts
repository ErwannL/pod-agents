/**
 * Lot horaire : rattrapage des cartes dont l'événement n'est jamais arrivé (panne),
 * reprise de la file d'attente, résumé quotidien.
 */
import type { tamis } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { construireResume } from "../src/resume.ts";
import { nouvelleCarte, trieur } from "./aides.ts";
import { creerEnvironnement } from "./simulation/environnement.ts";
import { modeleMuet } from "./simulation/modeles-factices.ts";
import { A, delegationTamis } from "./simulation/monde-demo.ts";

type EntreeJournal = tamis.EntreeJournal;
type Suggestion = tamis.Suggestion;

describe("rattrapage", () => {
  it("trie une carte dont l'événement n'a jamais été livré", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    const { carte } = nouvelleCarte(env); // aucun appel à traiterEvenement : l'événement est perdu
    const bilan = await env.tamis.lotHoraire(env.ctxDelegue("del_paul_produit"));
    expect(bilan).toMatchObject({ statut: "termine", rattrapees: 1, depuisFile: 0 });
    expect(await env.stockage.suggestions.parCarte(carte.id)).toHaveLength(1);
    // Une carte rattrapée n'est pas triée deux fois.
    env.horloge.avancer(3_600_000);
    expect((await env.tamis.lotHoraire(env.ctxDelegue("del_paul_produit"))).rattrapees).toBe(0);
  });

  it("ne rattrape ni les cartes manuelles (par défaut), ni celles créées par Tamis, ni celles d'avant la délégation", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    const ancienne = nouvelleCarte(env);
    env.horloge.avancer(60_000);
    delegationTamis(env.orqea, { createdAt: env.horloge.now().toISOString() });
    env.horloge.avancer(60_000);
    nouvelleCarte(env, { source: "manual" });
    nouvelleCarte(env, { acteur: { type: "system", via: ["tamis"] } });
    const bilan = await env.tamis.lotHoraire(env.ctxDelegue("del_paul_produit"));
    expect(bilan.rattrapees).toBe(0);
    expect(await env.stockage.suggestions.parCarte(ancienne.carte.id)).toEqual([]);
  });

  it("avance avec un curseur : des cartes exclues en tête de liste ne cachent pas les suivantes", async () => {
    const env = creerEnvironnement({ modele: trieur(), config: { lotTaille: 2 } });
    delegationTamis(env.orqea);
    for (let i = 0; i < 10; i += 1) {
      env.horloge.avancer(60_000);
      nouvelleCarte(env, { source: "manual", titre: `Note manuelle ${i}` });
    }
    env.horloge.avancer(60_000);
    const manquee = nouvelleCarte(env, { source: "form" });
    const ctx = () => env.ctxDelegue("del_paul_produit");
    // Lot 1 : 8 cartes manuelles lues et dépassées (2 × 4), aucune à trier.
    expect((await env.tamis.lotHoraire(ctx())).rattrapees).toBe(0);
    // Lot 2 : la lecture repart après le curseur et trouve la carte manquée.
    expect((await env.tamis.lotHoraire(ctx())).rattrapees).toBe(1);
    expect(await env.stockage.suggestions.parCarte(manquee.carte.id)).toHaveLength(1);
  });

  it("refuse une délégation révoquée", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    const ctx = env.ctxDelegue("del_paul_produit");
    env.orqea.revoquerDelegation("del_paul_produit");
    expect(await env.tamis.lotHoraire(ctx)).toMatchObject({ statut: "refuse", motif: "unauthorized" });
  });
});

describe("résumé quotidien", () => {
  async function journeeDeTri() {
    const modele = trieur();
    const env = creerEnvironnement({ modele, depart: "2026-12-10T09:00:00Z" });
    delegationTamis(env.orqea);
    for (const titre of ["Le paiement échoue sur Android", "Export PDF vide"]) {
      const { evenement } = nouvelleCarte(env, { titre });
      await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    }
    env.modele = modeleMuet();
    const { evenement } = nouvelleCarte(env, { titre: "Carte illisible" });
    await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    env.modele = modele;
    return env;
  }

  it("envoie au propriétaire le résumé de la veille, une fois, après 8 h (heure locale)", async () => {
    const env = await journeeDeTri();
    const ctx = () => env.ctxDelegue("del_paul_produit");
    env.horloge.fixer("2026-12-11T06:30:00Z"); // 7 h 30 à Paris
    expect((await env.tamis.lotHoraire(ctx())).resumeEnvoye).toBe(false);
    env.horloge.fixer("2026-12-11T07:30:00Z"); // 8 h 30 à Paris
    expect((await env.tamis.lotHoraire(ctx())).resumeEnvoye).toBe(true);
    const resumes = env.notifications.filter((n) => n.notification.kind === "summary");
    expect(resumes).toEqual([
      {
        userId: A.id,
        notification: {
          kind: "summary",
          title: "Tri de Tamis d'hier",
          body: "2 entrées triées, aucun doublon fusionné, 1 à votre attention.",
        },
      },
    ]);
    env.horloge.avancer(3_600_000);
    expect((await env.tamis.lotHoraire(ctx())).resumeEnvoye).toBe(false);
  });

  it("est facultatif : désactivé par l'option, rien n'est envoyé", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea, { options: { "tamis.resume_quotidien": false } });
    const { evenement } = nouvelleCarte(env);
    await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    env.horloge.fixer("2026-12-11T09:00:00Z");
    expect((await env.tamis.lotHoraire(env.ctxDelegue("del_paul_produit"))).resumeEnvoye).toBe(false);
  });

  it("n'envoie rien pour une journée sans tri", async () => {
    const env = creerEnvironnement({ modele: trieur() });
    delegationTamis(env.orqea);
    env.horloge.fixer("2026-12-11T09:00:00Z");
    expect((await env.tamis.lotHoraire(env.ctxDelegue("del_paul_produit"))).resumeEnvoye).toBe(false);
    expect(env.notifications).toEqual([]);
  });

  it("compte les doublons fusionnés acceptés ce jour-là (« 12 entrées triées, 2 doublons fusionnés, 1 à votre attention »)", () => {
    const jour = "2026-12-10";
    const le = "2026-12-10T10:00:00.000Z";
    const entree = (i: number, issue: EntreeJournal["issue"]): EntreeJournal => ({
      id: `tri_${i}`,
      delegationId: "d",
      proprietaireId: "1",
      boardId: 10,
      listeId: 100,
      cardId: i,
      revision: 1,
      creeLe: le,
      issue,
      gestes: [],
      suggestionIds: [],
      doublons: 0,
      refus: 0,
      dryRun: false,
    });
    const entrees = [
      ...Array.from({ length: 7 }, (_, i) => entree(i, "applique")),
      ...Array.from({ length: 5 }, (_, i) => entree(10 + i, "suggere")),
      entree(20, "a_votre_attention"),
      { ...entree(21, "applique"), creeLe: "2026-12-09T10:00:00.000Z" },
    ];
    const fusion = {
      type: "fusion",
      statut: "acceptee",
      decideeLe: le,
      fusion: { principaleId: 1, relieesIds: [2, 3] },
    } as unknown as Suggestion;
    const resume = construireResume(entrees, [fusion], jour, "Europe/Paris");
    expect(resume.texte).toBe("12 entrées triées, 2 doublons fusionnés, 1 à votre attention");
    expect(resume).toMatchObject({ appliquees: 7, suggerees: 5, aVotreAttention: 1, doublonsFusionnes: 2 });
  });
});
