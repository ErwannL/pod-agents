// Dépôt du rapport programmé d'Écho (V3, niveau `delegated`).
//
// Les deux SEULES écritures que le Pod fait lui-même pour Écho, sans clic, et seulement sous une
// délégation qui les nomme dans `writesWithoutConfirmation` (SEC-08, SEC-14). Cahier d'Écho
// (docs/agents/echo.md, V3) : « le rapport est déposé (carte ou notification), jamais envoyé hors
// d'Orqea sans confirmation ».
//
// - `deposit_report_card` : une carte « Compte rendu » dans une liste du board délégué ;
// - `notify_author` : une notification Orqea à l'auteur du rapport, c'est-à-dire au porteur du jeton
//   de la délégation. Aucun destinataire n'est un paramètre : Orqea le déduit du jeton (SEC-01).
//
// Garanties tenues ici, en plus du registre (qui refuse déjà ces outils en `chat`, hors délégation,
// hors `writesWithoutConfirmation`, et tout `boardId` non délégué) :
// - l'écriture passe par `tc.writer`, limité aux routes du catalogue marquées `delegatedWrite`
//   (`depositReportCard`, `notifyAuthor`) : rien ne peut sortir d'Orqea ;
// - le board est relu AVANT d'écrire, avec le jeton délégué : hors des droits = `not_found` (SEC-05),
//   board chiffré = refus (SEC-13), liste d'un autre board = `not_found` ; une délégation limitée à
//   une liste (`listId`) n'admet que celle-là ;
// - corps fermés, sans adresse ni lien libre ; le texte repasse le filtre de sortie (SEC-10) ;
// - `idempotencyKey` (clé d'unicité par période) transmise à Orqea : un dépôt rejoué ne crée rien.
//
// Ces outils ne sont pas déclarés par l'agent : le modèle ne les voit jamais. C'est l'orchestrateur
// du rapport programmé (`agents/echo/src/schedule.ts`) qui les appelle, par le registre, une fois le
// texte vérifié.

import { sanitizeModelText } from "@pod/core";
import { z } from "zod";
import { asList, id as idOf, isRecord, pick } from "./normalize.ts";
import { MAX_TITLE_LENGTH, assertNotEncrypted, exactText, idInput } from "./propose_publication.ts";
import { ToolError, defineTool, type ToolContext } from "./registry.ts";

/** Longueur maximale d'un rapport déposé (une sortie du modèle tient en 16 000 jetons). */
export const MAX_DEPOSIT_TEXT_LENGTH = 60_000;
/** Clé d'unicité : mêmes caractères que la clé d'un déclenchement différé de la passerelle. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

export type DepositToolName = "deposit_report_card" | "notify_author";

const idempotencyKey = z
  .string()
  .regex(IDEMPOTENCY_KEY)
  .describe("Clé d'unicité de la période (même clé = aucun second dépôt).");

/** Défense en profondeur : le registre a déjà fait ces contrôles avant d'appeler le handler. */
function delegatedWriter(tc: ToolContext, boardId: string) {
  const delegation = tc.delegation;
  if (tc.trigger === "chat" || delegation === null || tc.writer === undefined) {
    throw new ToolError("not_allowed", "Ce dépôt n'existe que pour un rapport programmé, sous délégation.", "denied");
  }
  if (!delegation.boardIds.includes(boardId)) {
    throw new ToolError("not_found", "Introuvable (ou inaccessible pour vous).", "not_found");
  }
  return { writer: tc.writer, delegation };
}

/** Relit le board avec le jeton délégué : accessible, non chiffré ; rend ses listes. */
async function readDelegatedBoard(tc: ToolContext, boardId: string) {
  const body = await tc.orqea.get("listLists", { boardId });
  assertNotEncrypted(body, undefined, tc);
  if (!isRecord(body) && !Array.isArray(body)) {
    throw new ToolError("upstream_invalid", "La réponse d'Orqea est inattendue : le rapport n'est pas déposé.", "error");
  }
  return asList(body, "lists", "columns");
}

function duplicateOf(body: unknown): boolean {
  return isRecord(body) && body.duplicate === true;
}

export const depositReportCardTool = defineTool({
  name: "deposit_report_card",
  level: "delegated",
  activity: { fr: "dépose le compte rendu…", en: "is filing the report…" },
  description:
    "Rapport programmé seulement : dépose le compte rendu vérifié dans une carte « Compte rendu » de la liste choisie du board délégué. " +
    "Écriture sans confirmation, refusée en conversation et hors délégation.",
  input: z.strictObject({
    boardId: idInput("Board délégué du rapport programmé."),
    listId: idInput("Liste de ce board où déposer la carte « Compte rendu »."),
    title: exactText(MAX_TITLE_LENGTH, "Titre de la carte."),
    text: exactText(MAX_DEPOSIT_TEXT_LENGTH, "Texte vérifié du compte rendu (Markdown), en description de la carte."),
    idempotencyKey,
  }),
  async handler(input, tc) {
    const boardId = String(input.boardId);
    const listId = String(input.listId);
    const { writer, delegation } = delegatedWriter(tc, boardId);
    if (typeof delegation.listId === "string" && delegation.listId !== listId) {
      throw new ToolError("not_found", "Liste introuvable sur ce board.", "not_found");
    }
    const lists = await readDelegatedBoard(tc, boardId);
    if (!lists.some((l) => String(idOf(pick(l, "id", "list_id", "listId"))) === listId)) {
      throw new ToolError("not_found", "Liste introuvable sur ce board.", "not_found");
    }
    const body = await writer.post(
      "depositReportCard",
      { boardId },
      { listId, title: input.title, description: sanitizeModelText(input.text, tc.links), idempotencyKey: input.idempotencyKey },
    );
    const raw: unknown = isRecord(body) && isRecord(body.card) ? body.card : isRecord(body) && isRecord(body.task) ? body.task : body;
    const cardId = isRecord(raw) ? idOf(pick(raw, "id", "card_id", "cardId")) : null;
    return {
      deposited: true,
      duplicate: duplicateOf(body),
      card: cardId === null ? null : { id: String(cardId), boardId, listId, url: tc.links.cardUrl(boardId, cardId) },
    };
  },
});

export const notifyAuthorTool = defineTool({
  name: "notify_author",
  level: "delegated",
  activity: { fr: "prévient l'auteur du rapport…", en: "is notifying the report's author…" },
  description:
    "Rapport programmé seulement : dépose le compte rendu (ou l'avis « non vérifié ») en notification Orqea à l'auteur du rapport, " +
    "seul destinataire possible. Écriture sans confirmation, refusée en conversation et hors délégation.",
  input: z.strictObject({
    boardId: idInput("Board délégué du rapport programmé."),
    title: exactText(MAX_TITLE_LENGTH, "Titre de la notification."),
    text: exactText(MAX_DEPOSIT_TEXT_LENGTH, "Texte du compte rendu (Markdown), ou l'avis de relecture suivi du texte."),
    unverified: z.boolean().describe("Vrai si le rapport n'a pas passé la vérification : rien n'a été déposé ailleurs."),
    idempotencyKey,
  }),
  async handler(input, tc) {
    const boardId = String(input.boardId);
    const { writer } = delegatedWriter(tc, boardId);
    await readDelegatedBoard(tc, boardId);
    const body = await writer.post(
      "notifyAuthor",
      { boardId },
      { title: input.title, text: sanitizeModelText(input.text, tc.links), unverified: input.unverified, idempotencyKey: input.idempotencyKey },
    );
    return { notified: true, duplicate: duplicateOf(body), boardId, unverified: input.unverified };
  },
});

/**
 * Outils de dépôt d'Écho V3. PAS dans `createDefaultRegistry` : le banc de cloisonnement commun
 * (`evals/isolation/isolation.test.ts`) appelle chaque outil en `chat`, où un outil `delegated` est
 * toujours refusé. Leurs sondes (`DELEGATED_PROBES`) sont jouées sous délégation par
 * `agents/echo/test/deposit-isolation.test.ts` ; Écho les enregistre lui-même pour son dépôt.
 */
export const REPORT_DEPOSIT_TOOLS = [depositReportCardTool, notifyAuthorTool] as const;
