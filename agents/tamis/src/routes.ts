/**
 * Routes propres à Tamis, montées par la passerelle sous `/agents/tamis` et appelées
 * par le front avec le jeton `pod` de l'utilisateur connecté (attendu du socle : le
 * montage des routes d'un agent, voir `socle.ts`). Les lectures passent par le lecteur
 * du client Orqea du socle, lié au contexte de l'utilisateur.
 *
 * Toute donnée du Pod n'est rendue qu'après une lecture réussie dans Orqea avec ce
 * jeton : ce que l'utilisateur ne voit pas dans Orqea, il ne le voit pas ici
 * (`404` identique pour « inexistant » et « hors droits », SEC-05).
 */
import type { UserContext } from "@pod/core";
import { tamis } from "@pod/tools";
import { confirmerAnnulation, preparerAnnulation, type ErreurAnnulation } from "./annulation.ts";
import { veille } from "./config.ts";
import type { ContexteTamisClient } from "./pipeline.ts";
import { construireResume, tauxAccord } from "./resume.ts";
import type { AgentRoute, AgentRouteResponse } from "./socle.ts";

type Suggestion = tamis.Suggestion;
type EntreeJournal = tamis.EntreeJournal;

const INTROUVABLE: AgentRouteResponse = {
  status: 404,
  body: { erreur: "introuvable", message: "Introuvable." },
};
const INDISPONIBLE: AgentRouteResponse = {
  status: 503,
  body: { erreur: "indisponible", message: "Orqea ne répond pas, réessayez dans un instant." },
};

/** Lecture refusée : `404` sauf si Orqea est injoignable (`503`). */
function refusLecture(erreur: tamis.ErreurLecture | tamis.ErreurPortee): AgentRouteResponse {
  return erreur === "unavailable" || erreur === "reponse_invalide" ? INDISPONIBLE : INTROUVABLE;
}

function entier(valeur: string | undefined): number | undefined {
  if (valeur === undefined || !/^[1-9]\d{0,15}$/.test(valeur)) return undefined;
  return Number(valeur);
}

function vueSuggestion(s: Suggestion) {
  return {
    id: s.id,
    type: s.type,
    cardId: s.cardId,
    revision: s.revision,
    creeeLe: s.creeeLe,
    statut: s.statut,
    essai: s.dryRun,
    confiance: s.confiance,
    etiquettes: s.etiquettes,
    priorite: s.priorite,
    liste: s.liste,
    doublonIds: s.doublonIds,
    manquants: s.manquants,
    ...(s.fusion ? { fusion: s.fusion } : {}),
    ...(s.boardCible ? { boardCible: s.boardCible } : {}),
    /** Texte brut : le front l'affiche comme texte, jamais comme Markdown ou HTML (SEC-10). */
    raison: s.raison,
    propositions: s.propositions,
  };
}

function vueTri(e: EntreeJournal) {
  return {
    id: e.id,
    cardId: e.cardId,
    creeLe: e.creeLe,
    issue: e.issue,
    ...(e.motifAttention ? { motifAttention: e.motifAttention } : {}),
    gestes: e.gestes.map((g) => ({ type: g.type, cible: g.cible, avant: g.avant })),
    suggestionIds: e.suggestionIds,
    doublons: e.doublons,
    essai: e.dryRun,
    ...(e.annulableJusqua ? { annulableJusqua: e.annulableJusqua } : {}),
    ...(e.annuleeLe ? { annuleeLe: e.annuleeLe } : {}),
  };
}

/** Vérifie que l'utilisateur voit la liste dans Orqea (board non chiffré). */
async function listeAccessible(
  t: ContexteTamisClient,
  ctx: UserContext,
  boardId: number,
  listeId: number,
): Promise<AgentRouteResponse | undefined> {
  const lecteur = t.orqea.reader(ctx);
  const board = await tamis.verifierBoard(lecteur, boardId);
  if (!board.ok) return refusLecture(board.error);
  const listes = await tamis.lireListes(lecteur, boardId);
  if (!listes.ok) return refusLecture(listes.error);
  return listes.data.some((l) => l.id === listeId && l.boardId === boardId) ? undefined : INTROUVABLE;
}

function reponseAnnulation(erreur: ErreurAnnulation): AgentRouteResponse {
  switch (erreur) {
    case "not_found":
      return INTROUVABLE;
    case "deja_annule":
      return { status: 409, body: { erreur, message: "Ce tri a déjà été annulé." } };
    case "delai_depasse":
      return { status: 410, body: { erreur, message: "Le délai d'annulation de 7 jours est dépassé." } };
    case "rien_a_annuler":
      return {
        status: 409,
        body: { erreur, message: "Rien à annuler : la carte a été modifiée depuis le tri de Tamis." },
      };
    case "unavailable":
      return INDISPONIBLE;
  }
}

export function routesTamis(t: ContexteTamisClient): AgentRoute[] {
  return [
    {
      // Bandeau de la carte : « Tamis suggère… » et « Rangé par Tamis · Annuler ».
      method: "GET",
      path: "/cartes/:cardId/suggestions",
      async handler({ ctx, params }) {
        const cardId = entier(params["cardId"]);
        if (cardId === undefined) return INTROUVABLE;
        const lecteur = t.orqea.reader(ctx);
        const carte = await tamis.lireCarte(lecteur, cardId);
        if (!carte.ok) return refusLecture(carte.error);
        const board = await tamis.verifierBoard(lecteur, carte.data.boardId);
        if (!board.ok) return refusLecture(board.error);
        const maintenant = t.clock.now();
        const suggestions: Suggestion[] = [];
        for (const s of await t.stockage.suggestions.parCarte(cardId)) {
          if (s.statut !== "en_attente" || s.boardId !== carte.data.boardId) continue;
          // Un board de destination n'est montré qu'à qui peut le voir.
          if (s.boardCible) {
            const cible = await tamis.lireBoard(lecteur, s.boardCible.id);
            if (!cible.ok || cible.data.chiffre) continue;
          }
          suggestions.push(s);
        }
        const tris = (await t.stockage.journal.parCarte(cardId))
          .filter(
            (e) =>
              e.boardId === carte.data.boardId &&
              e.gestes.length > 0 &&
              !e.annuleeLe &&
              e.annulableJusqua !== undefined &&
              new Date(e.annulableJusqua) > maintenant,
          )
          .sort((a, b) => b.creeLe.localeCompare(a.creeLe));
        return {
          status: 200,
          body: {
            suggestions: suggestions.map(vueSuggestion),
            triApplique: tris[0] ? vueTri(tris[0]) : null,
          },
        };
      },
    },
    {
      // « Accepter » (après exécution des propositions par le front) ou « Ignorer ».
      method: "POST",
      path: "/suggestions/:suggestionId/decision",
      async handler({ ctx, params, body }) {
        const decision = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["decision"] : undefined;
        if (decision !== "acceptee" && decision !== "ignoree") {
          return { status: 400, body: { erreur: "decision_invalide", message: "Décision attendue : acceptee ou ignoree." } };
        }
        const suggestion = await t.stockage.suggestions.obtenir(params["suggestionId"] ?? "");
        if (!suggestion) return INTROUVABLE;
        const carte = await tamis.lireCarte(t.orqea.reader(ctx), suggestion.cardId);
        if (!carte.ok) return refusLecture(carte.error);
        if (carte.data.boardId !== suggestion.boardId) return INTROUVABLE;
        if (suggestion.statut !== "en_attente") {
          return { status: 409, body: { erreur: "deja_decidee", message: "Cette suggestion a déjà été traitée." } };
        }
        const decidee = await t.stockage.suggestions.decider(suggestion.id, decision, ctx.user.id, t.clock.now());
        return decidee ? { status: 200, body: vueSuggestion(decidee) } : INTROUVABLE;
      },
    },
    {
      // Journal des tris, dans les réglages de la liste.
      method: "GET",
      path: "/boards/:boardId/listes/:listId/journal",
      async handler({ ctx, params, query }) {
        const boardId = entier(params["boardId"]);
        const listeId = entier(params["listId"]);
        if (boardId === undefined || listeId === undefined) return INTROUVABLE;
        const refus = await listeAccessible(t, ctx, boardId, listeId);
        if (refus) return refus;
        const limite = Math.min(entier(query["limite"]) ?? 50, 200);
        const entrees = (await t.stockage.journal.parListe(listeId))
          .filter((e) => e.boardId === boardId)
          .sort((a, b) => b.creeLe.localeCompare(a.creeLe))
          .slice(0, limite);
        return { status: 200, body: { tris: entrees.map(vueTri) } };
      },
    },
    {
      method: "GET",
      path: "/boards/:boardId/listes/:listId/resume",
      async handler({ ctx, params, query }) {
        const boardId = entier(params["boardId"]);
        const listeId = entier(params["listId"]);
        if (boardId === undefined || listeId === undefined) return INTROUVABLE;
        const refus = await listeAccessible(t, ctx, boardId, listeId);
        if (refus) return refus;
        const fuseau = t.config.fuseauParDefaut;
        const jour = /^\d{4}-\d{2}-\d{2}$/.test(query["jour"] ?? "") ? (query["jour"] as string) : veille(t.clock.now(), fuseau);
        const resume = construireResume(
          (await t.stockage.journal.parListe(listeId)).filter((e) => e.boardId === boardId),
          (await t.stockage.suggestions.parListe(listeId)).filter((s) => s.boardId === boardId),
          jour,
          fuseau,
        );
        return { status: 200, body: resume };
      },
    },
    {
      // État de Tamis sur la liste : file d'attente, suspension, période d'essai.
      method: "GET",
      path: "/boards/:boardId/listes/:listId/etat",
      async handler({ ctx, params }) {
        const boardId = entier(params["boardId"]);
        const listeId = entier(params["listId"]);
        if (boardId === undefined || listeId === undefined) return INTROUVABLE;
        const refus = await listeAccessible(t, ctx, boardId, listeId);
        if (refus) return refus;
        const etats = await t.stockage.delegations.parListe(listeId);
        let enAttente = 0;
        for (const etat of etats) enAttente += await t.stockage.file.taille(etat.delegationId);
        const suspendue = etats.find((e) => e.suspendue)?.suspendue ?? null;
        const debutEssai = etats.map((e) => e.v2DepuisLe).find((d) => d !== undefined) ?? null;
        const accord = tauxAccord((await t.stockage.suggestions.parListe(listeId)).filter((s) => s.boardId === boardId));
        return {
          status: 200,
          body: {
            enAttente,
            suspendue,
            essai: {
              debut: debutEssai,
              fin: debutEssai ? new Date(new Date(debutEssai).getTime() + t.config.essaiJours * 86_400_000).toISOString() : null,
              ...accord,
            },
          },
        };
      },
    },
    {
      // Prépare l'annulation : appels inverses que le front exécutera.
      method: "GET",
      path: "/tris/:triId/annulation",
      async handler({ ctx, params }) {
        const plan = await preparerAnnulation(t.orqea, t.stockage.journal, ctx, params["triId"] ?? "", t.clock.now());
        return plan.ok ? { status: 200, body: plan.data } : reponseAnnulation(plan.error);
      },
    },
    {
      // Le front a exécuté l'annulation : le journal le note.
      method: "POST",
      path: "/tris/:triId/annulation",
      async handler({ ctx, params }) {
        const fait = await confirmerAnnulation(t.orqea, t.stockage.journal, ctx, params["triId"] ?? "", t.clock.now());
        return fait.ok ? { status: 200, body: vueTri(fait.data) } : reponseAnnulation(fait.error);
      },
    },
    {
      // Avant de créer la délégation : Tamis refuse les boards chiffrés (SEC-13).
      method: "GET",
      path: "/boards/:boardId/activable",
      async handler({ ctx, params }) {
        const boardId = entier(params["boardId"]);
        if (boardId === undefined) return INTROUVABLE;
        const board = await tamis.verifierBoard(t.orqea.reader(ctx), boardId);
        if (board.ok) return { status: 200, body: { activable: true } };
        if (board.error === "board_chiffre") {
          return {
            status: 200,
            body: {
              activable: false,
              raison: "board_chiffre",
              message: "Tamis ne peut pas être activé sur un board chiffré : son contenu n'entre jamais dans le Pod.",
            },
          };
        }
        return board.error === "unavailable" ? INDISPONIBLE : INTROUVABLE;
      },
    },
  ];
}
