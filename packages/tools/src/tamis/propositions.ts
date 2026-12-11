/**
 * Construction des propositions de Tamis : les appels exacts que le front
 * exécutera avec la session de l'utilisateur. Les textes (libellés, commentaires)
 * sont écrits par le code à partir de phrases fixes ; aucun texte du modèle ni de
 * la carte n'entre dans un appel.
 */
import type { ApiCall, Proposal } from "../../../../agents/tamis/src/socle.js";
import { createProposal } from "../../../../agents/tamis/src/socle.js";
import type { Carte, Etiquette, Liste, Priorite } from "./orqea.js";
import { ROUTES_FRONT, estAppelProposable } from "./orqea.js";
import type { GesteApplique } from "./ports.js";
import type { CodeManquant } from "./vocabulaire.js";
import { LIBELLES_MANQUANTS } from "./vocabulaire.js";

export const AGENT_ID = "tamis";

type FabriqueId = (prefixe: string) => string;

function proposition(nouvelId: FabriqueId, kind: string, summary: string, calls: ApiCall[]): Proposal {
  for (const appel of calls) {
    if (!estAppelProposable(appel)) {
      throw new Error(`Appel non proposable par Tamis : ${appel.method} ${appel.path}`);
    }
  }
  return createProposal({ id: nouvelId("prop"), agentId: AGENT_ID, kind, summary, calls });
}

function citer(titres: readonly string[]): string {
  return titres.map((t) => `« ${t} »`).join(", ");
}

export function propositionEtiquettes(nouvelId: FabriqueId, cardId: number, etiquettes: readonly Etiquette[]) {
  return proposition(
    nouvelId,
    "etiquettes",
    `${etiquettes.length > 1 ? "Ajouter les étiquettes" : "Ajouter l'étiquette"} ${citer(etiquettes.map((e) => e.titre))}`,
    etiquettes.map((e) => ({ method: "POST", path: ROUTES_FRONT.etiquettes(cardId), body: { label_id: e.id } })),
  );
}

export function propositionPriorite(nouvelId: FabriqueId, cardId: number, priorite: Priorite) {
  return proposition(nouvelId, "priorite", `Priorité ${citer([priorite.titre])}`, [
    { method: "PUT", path: ROUTES_FRONT.carte(cardId), body: { priority_id: priorite.id } },
  ]);
}

export function propositionListe(nouvelId: FabriqueId, cardId: number, liste: Liste) {
  return proposition(nouvelId, "liste", `Ranger dans la liste ${citer([liste.titre])}`, [
    { method: "POST", path: ROUTES_FRONT.deplacer(cardId), body: { list_id: liste.id } },
  ]);
}

/** Texte fixe : il n'énumère que des libellés du code. */
export function texteManquants(manquants: readonly CodeManquant[]): string {
  const libelles = manquants.map((code) => LIBELLES_MANQUANTS[code]);
  const liste =
    libelles.length <= 1
      ? (libelles[0] ?? "")
      : `${libelles.slice(0, -1).join(", ")} et ${libelles[libelles.length - 1] ?? ""}`;
  return `Pour traiter ce signalement, il manque ${liste}. (Commentaire proposé par Tamis)`;
}

export function propositionCommentaireManquants(
  nouvelId: FabriqueId,
  cardId: number,
  manquants: readonly CodeManquant[],
) {
  return proposition(nouvelId, "commentaire_manquants", "Demander les informations manquantes", [
    { method: "POST", path: ROUTES_FRONT.commentaires(cardId), body: { content: texteManquants(manquants) } },
  ]);
}

/**
 * Fusion : une carte principale, et un commentaire de liaison sur chacune des
 * autres ; aucune suppression, aucun archivage.
 */
export function propositionFusion(nouvelId: FabriqueId, principaleId: number, relieesIds: readonly number[]) {
  const calls: ApiCall[] = relieesIds.map((id) => ({
    method: "POST",
    path: ROUTES_FRONT.commentaires(id),
    body: { content: `Doublon de la carte #${principaleId}, regroupé par Tamis.` },
  }));
  calls.push({
    method: "POST",
    path: ROUTES_FRONT.commentaires(principaleId),
    body: { content: `Cartes regroupées ici par Tamis : ${relieesIds.map((id) => `#${id}`).join(", ")}.` },
  });
  return proposition(
    nouvelId,
    "fusion",
    `Regrouper ${relieesIds.length + 1} cartes sous la carte #${principaleId}`,
    calls,
  );
}

export function propositionChangementBoard(
  nouvelId: FabriqueId,
  cardId: number,
  board: { id: number; titre: string },
  listeId: number,
) {
  return proposition(nouvelId, "changement_board", `Déplacer vers le board ${citer([board.titre])}`, [
    { method: "POST", path: ROUTES_FRONT.changerDeBoard(cardId), body: { board_id: board.id, list_id: listeId } },
  ]);
}

/**
 * Appels inverses d'un tri appliqué, dans l'ordre inverse des gestes. Un geste dont
 * l'état a changé depuis (modifié par un humain) n'est pas défait.
 */
export function appelsAnnulation(
  carte: Pick<Carte, "id" | "listId" | "prioriteId" | "etiquetteIds">,
  gestes: readonly GesteApplique[],
): { calls: ApiCall[]; ignores: GesteApplique[] } {
  const calls: ApiCall[] = [];
  const ignores: GesteApplique[] = [];
  for (const geste of [...gestes].reverse()) {
    if (geste.type === "move_same_board") {
      if (carte.listId === geste.cible && geste.avant !== null) {
        calls.push({ method: "POST", path: ROUTES_FRONT.deplacer(carte.id), body: { list_id: geste.avant } });
      } else ignores.push(geste);
    } else if (geste.type === "priority") {
      if (carte.prioriteId === geste.cible) {
        calls.push({ method: "PUT", path: ROUTES_FRONT.carte(carte.id), body: { priority_id: geste.avant } });
      } else ignores.push(geste);
    } else if (carte.etiquetteIds.includes(geste.cible)) {
      calls.push({ method: "DELETE", path: ROUTES_FRONT.etiquette(carte.id, geste.cible) });
    } else {
      ignores.push(geste);
    }
  }
  return { calls, ignores };
}

export function propositionAnnulation(nouvelId: FabriqueId, calls: ApiCall[]) {
  return proposition(nouvelId, "annulation", "Annuler le tri de Tamis", calls);
}
