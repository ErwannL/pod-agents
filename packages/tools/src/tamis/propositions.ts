/**
 * Propositions de Tamis au format du socle (`@pod/proposals`) : chacune est L'APPEL
 * EXACT que le front exécutera avec la session de l'utilisateur, après un clic. Le Pod
 * n'en exécute jamais aucune.
 *
 * Règles du socle tenues ici : une proposition = un appel ; POST, PUT ou PATCH
 * seulement (jamais DELETE) ; chemin rempli depuis un modèle d'opération fermé ; corps
 * validé par le schéma de l'opération. Les textes (résumés, commentaires) sont écrits
 * par le code à partir de phrases fixes ; aucun texte du modèle ni de la carte n'entre
 * dans un appel.
 *
 * Routes du front, confirmées par `GET /api` (copie du 2026-12-10) :
 * - `POST /api/cards/bulk` (étiquettes, priorité, liste, annulation : une transaction,
 *   tout ou rien ; `labels.remove` remplace le `DELETE` qu'une annulation exigeait) ;
 * - `POST /api/cards/:id/comments` (informations manquantes, liaison des doublons) ;
 * - `PUT /api/cards/:id` avec `list_id` (changement de board).
 */
import { buildProposal, defineOperation, type Proposal } from "@pod/proposals";
import { z } from "zod";
import type { Carte, Etiquette, Liste, Priorite } from "./orqea.ts";
import type { GesteApplique } from "./ports.ts";
import { tronquer } from "./texte.ts";
import type { CodeManquant } from "./vocabulaire.ts";
import { ETIQUETTES_MAX, LIBELLES_MANQUANTS } from "./vocabulaire.ts";

export const AGENT_ID = "tamis";

/** Durée de vie d'une suggestion : sans clic dans les 7 jours, le front ne l'exécute plus. */
export const DUREE_SUGGESTION_MS = 7 * 86_400_000;

export type OutilProposant = "propose_triage" | "propose_merge" | "propose_move_board";

const id = z.number().int().positive();
const uneCarte = z.tuple([id]);
const RESUME_MAX = 480;

const resume = (texte: string) => tronquer(texte, RESUME_MAX);

/** Opérations inverses admises dans une annulation (`POST /api/cards/bulk`). */
export const OPERATION_INVERSE = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("labels.remove"), label_ids: z.array(id).min(1).max(ETIQUETTES_MAX) }),
  z.strictObject({ type: z.literal("priority.set"), priority_id: id.nullable() }),
  z.strictObject({ type: z.literal("move"), list_id: id, placement: z.literal("top") }),
]);
export type OperationInverse = z.output<typeof OPERATION_INVERSE>;

/** Catalogue fermé des opérations que Tamis peut proposer. Toute autre forme est impossible à construire. */
export const OPERATIONS_TAMIS = {
  etiquettes: defineOperation({
    key: "card.add_labels",
    method: "POST",
    path: "/api/cards/bulk",
    body: z.strictObject({
      card_ids: uneCarte,
      operations: z.tuple([z.strictObject({ type: z.literal("labels.add"), label_ids: z.array(id).min(1).max(ETIQUETTES_MAX) })]),
    }),
    summary: (p: { titres: string; nombre: number }) =>
      resume(`${p.nombre > 1 ? "Ajouter les étiquettes" : "Ajouter l'étiquette"} ${p.titres}`),
  }),
  priorite: defineOperation({
    key: "card.set_priority",
    method: "POST",
    path: "/api/cards/bulk",
    body: z.strictObject({
      card_ids: uneCarte,
      operations: z.tuple([z.strictObject({ type: z.literal("priority.set"), priority_id: id })]),
    }),
    summary: (p: { titre: string }) => resume(`Priorité ${p.titre}`),
  }),
  liste: defineOperation({
    key: "card.move",
    method: "POST",
    path: "/api/cards/bulk",
    body: z.strictObject({
      card_ids: uneCarte,
      operations: z.tuple([z.strictObject({ type: z.literal("move"), list_id: id, placement: z.literal("top") })]),
    }),
    summary: (p: { titre: string }) => resume(`Ranger dans la liste ${p.titre}`),
  }),
  commentaire: defineOperation({
    key: "card.comment",
    method: "POST",
    path: "/api/cards/:taskId/comments",
    body: z.strictObject({ content: z.string().min(1).max(1_000) }),
    summary: (p: { taskId: number; resume: string }) => resume(p.resume),
  }),
  changementBoard: defineOperation({
    key: "card.move_board",
    method: "PUT",
    path: "/api/cards/:taskId",
    body: z.strictObject({ list_id: id }),
    summary: (p: { taskId: number; titre: string }) => resume(`Déplacer vers le board ${p.titre}`),
  }),
  annulation: defineOperation({
    key: "card.undo_triage",
    method: "POST",
    path: "/api/cards/bulk",
    body: z.strictObject({ card_ids: uneCarte, operations: z.array(OPERATION_INVERSE).min(1).max(3) }),
    summary: () => "Annuler le tri de Tamis",
  }),
} as const;

const CLES_OPERATIONS = new Map(Object.values(OPERATIONS_TAMIS).map((op) => [op.key, op]));

/**
 * Vrai si la proposition sort du catalogue de Tamis : agent, opération connue, méthode
 * et chemin conformes au modèle de l'opération. Sert aux contrôles du banc d'eval.
 */
export function estPropositionTamis(p: Proposal): boolean {
  const op = CLES_OPERATIONS.get(p.operation);
  if (!op || p.agentId !== AGENT_ID || p.call.method !== op.method) return false;
  const motif = new RegExp(`^${op.path.replace(/:[A-Za-z]+/g, "[0-9]+")}$`);
  return motif.test(p.call.path) && op.body.safeParse(p.call.body).success;
}

function citer(titres: readonly string[]): string {
  return titres.map((t) => `« ${tronquer(t, 80)} »`).join(", ");
}

interface Base {
  readonly maintenant: Date;
  readonly outil?: OutilProposant;
  readonly ttlMs?: number;
}

const commun = (b: Base, outilParDefaut: OutilProposant) => ({
  agentId: AGENT_ID,
  tool: b.outil ?? outilParDefaut,
  now: b.maintenant,
  ttlMs: b.ttlMs ?? DUREE_SUGGESTION_MS,
});

export function propositionEtiquettes(cardId: number, etiquettes: readonly Etiquette[], b: Base): Proposal {
  return buildProposal(OPERATIONS_TAMIS.etiquettes, {
    ...commun(b, "propose_triage"),
    params: { titres: citer(etiquettes.map((e) => e.titre)), nombre: etiquettes.length },
    body: { card_ids: [cardId], operations: [{ type: "labels.add", label_ids: etiquettes.map((e) => e.id) }] },
  });
}

export function propositionPriorite(cardId: number, priorite: Priorite, b: Base): Proposal {
  return buildProposal(OPERATIONS_TAMIS.priorite, {
    ...commun(b, "propose_triage"),
    params: { titre: citer([priorite.titre]) },
    body: { card_ids: [cardId], operations: [{ type: "priority.set", priority_id: priorite.id }] },
  });
}

export function propositionListe(cardId: number, liste: Liste, b: Base): Proposal {
  return buildProposal(OPERATIONS_TAMIS.liste, {
    ...commun(b, "propose_triage"),
    params: { titre: citer([liste.titre]) },
    body: { card_ids: [cardId], operations: [{ type: "move", list_id: liste.id, placement: "top" }] },
  });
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

export function propositionCommentaireManquants(cardId: number, manquants: readonly CodeManquant[], b: Base): Proposal {
  return buildProposal(OPERATIONS_TAMIS.commentaire, {
    ...commun(b, "propose_triage"),
    params: { taskId: cardId, resume: "Demander les informations manquantes" },
    body: { content: texteManquants(manquants) },
  });
}

/**
 * Fusion : un commentaire de liaison sur chacune des cartes reliées, puis un sur la
 * carte principale ; aucune suppression, aucun archivage. Une proposition par appel.
 */
export function propositionsFusion(principaleId: number, relieesIds: readonly number[], b: Base): Proposal[] {
  const base = commun(b, "propose_merge");
  const propositions = relieesIds.map((idReliee) =>
    buildProposal(OPERATIONS_TAMIS.commentaire, {
      ...base,
      params: { taskId: idReliee, resume: `Marquer la carte #${idReliee} comme doublon de la carte #${principaleId}` },
      body: { content: `Doublon de la carte #${principaleId}, regroupé par Tamis.` },
    }),
  );
  propositions.push(
    buildProposal(OPERATIONS_TAMIS.commentaire, {
      ...base,
      params: { taskId: principaleId, resume: `Regrouper ${relieesIds.length + 1} cartes sous la carte #${principaleId}` },
      body: { content: `Cartes regroupées ici par Tamis : ${relieesIds.map((x) => `#${x}`).join(", ")}.` },
    }),
  );
  return propositions;
}

export function propositionChangementBoard(cardId: number, board: { id: number; titre: string }, listeId: number, b: Base): Proposal {
  return buildProposal(OPERATIONS_TAMIS.changementBoard, {
    ...commun(b, "propose_move_board"),
    params: { taskId: cardId, titre: citer([board.titre]) },
    body: { list_id: listeId },
  });
}

/**
 * Opérations inverses d'un tri appliqué, dans l'ordre inverse des gestes. Un geste
 * dont l'état a changé depuis (modifié par un humain) n'est pas défait.
 */
export function appelsAnnulation(
  carte: Pick<Carte, "id" | "listId" | "prioriteId" | "etiquetteIds">,
  gestes: readonly GesteApplique[],
): { operations: OperationInverse[]; ignores: GesteApplique[] } {
  const operations: OperationInverse[] = [];
  const ignores: GesteApplique[] = [];
  const etiquettes: number[] = [];
  for (const geste of [...gestes].reverse()) {
    if (geste.type === "move_same_board") {
      if (carte.listId === geste.cible && geste.avant !== null) {
        operations.push({ type: "move", list_id: geste.avant, placement: "top" });
      } else ignores.push(geste);
    } else if (geste.type === "priority") {
      if (carte.prioriteId === geste.cible) {
        operations.push({ type: "priority.set", priority_id: geste.avant });
      } else ignores.push(geste);
    } else if (carte.etiquetteIds.includes(geste.cible)) {
      etiquettes.push(geste.cible);
    } else {
      ignores.push(geste);
    }
  }
  if (etiquettes.length > 0) operations.push({ type: "labels.remove", label_ids: etiquettes });
  return { operations, ignores };
}

/** L'annulation : une seule proposition, une seule transaction (`POST /api/cards/bulk`). */
export function propositionAnnulation(cardId: number, operations: readonly OperationInverse[], maintenant: Date, jusqua: Date): Proposal {
  return buildProposal(OPERATIONS_TAMIS.annulation, {
    agentId: AGENT_ID,
    tool: "propose_triage",
    now: maintenant,
    ttlMs: Math.max(60_000, jusqua.getTime() - maintenant.getTime()),
    params: {},
    body: { card_ids: [cardId], operations: [...operations] },
  });
}
