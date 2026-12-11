// Propositions de publication d'un compte rendu (Écho V2, niveau `propose`).
//
// Trois outils qui ne font qu'une PROPOSITION au format `@pod/proposals` : l'appel exact que le
// front exécutera avec le jeton de l'utilisateur après un clic sur « Confirmer » (SEC-08). Le Pod
// n'écrit jamais dans Orqea. La carte de confirmation montre `summary` et `call` : le texte exact
// (dans le corps de l'appel), la cible, et les destinataires par leur nom.
//
// Avant de proposer, chaque outil vérifie EN LECTURE que la cible est accessible (sinon
// `not_found`, SEC-05) et n'appartient pas à un board chiffré (SEC-13). Les destinataires d'un
// courriel sont des membres du board désignés par leur id : aucune adresse n'est acceptée, ni dans
// le schéma, ni dans les valeurs, ni dans la réponse d'Orqea.
//
// Le texte n'est jamais retouché, mais une proposition dont le texte porte un lien hors d'Orqea ou une
// image est refusée (SEC-10) : il ne passerait pas le filtre de sortie du socle.
//
// La proposition porte l'agent du contexte (`tc.agentId`), que le registre revérifie. Elle n'existe
// qu'en conversation (`tc.trigger === "chat"`) : en différé, personne ne peut la confirmer, et un
// rapport programmé se DÉPOSE par les outils `delegated` de `deposit_report.ts` (SEC-08, SEC-14).

import { sanitizeModelText } from "@pod/core";
import { MAX_PROPOSAL_BODY_BYTES, buildProposal, defineOperation, type Proposal } from "@pod/proposals";
import { z } from "zod";
import { asList, id as idOf, isEncrypted, isRecord, personName, pick, str } from "./normalize.ts";
import { ToolError, defineTool, type ToolContext } from "./registry.ts";

export const MAX_COMMENT_LENGTH = 10_000;
export const MAX_REPORT_LENGTH = 20_000;
export const MAX_TITLE_LENGTH = 200;
export const MAX_RECIPIENTS = 50;
const MAX_SUMMARY_LENGTH = 500;
const MAX_NAME_LENGTH = 120;

const ID = /^[1-9][0-9]{0,15}$/;
const LOOKS_LIKE_ADDRESS = /@|mailto:/i;

/** Identifiant Orqea fourni par le modèle : entier positif ou chaîne de chiffres. */
export const idInput = (description: string) =>
  z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(ID)]).describe(description);

/** Texte EXACT : jamais retouché (pas de `trim`), seulement borné et non vide. */
export const exactText = (max: number, description: string) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((v) => v.trim().length > 0, "Texte vide.")
    .describe(description);

// ── Opérations (modèles de chemin et corps fermés) ───────────────────────────────────────

export const COMMENT_CREATE = defineOperation({
  key: "comment.create",
  method: "POST",
  path: "/api/mcp/tasks/:taskId/comments",
  body: z.strictObject({ text: z.string().min(1).max(MAX_COMMENT_LENGTH) }),
  summary: (p: { taskId: string; taskTitle: string }) => `Publier ce texte en commentaire de la carte « ${p.taskTitle} »`,
});

export const REPORT_CARD_CREATE = defineOperation({
  key: "card.create",
  method: "POST",
  path: "/api/mcp/tasks",
  body: z.strictObject({
    boardId: z.string().regex(ID),
    listId: z.string().regex(ID),
    title: z.string().min(1).max(MAX_TITLE_LENGTH),
    description: z.string().min(1).max(MAX_REPORT_LENGTH),
  }),
  summary: (p: { listName: string }, b: { title: string }) => `Créer la carte « ${b.title} » dans la liste « ${p.listName} »`,
});

export const MEMBER_EMAIL_SEND = defineOperation({
  key: "board.email_members",
  method: "POST",
  path: "/api/mcp/boards/:boardId/member-emails",
  body: z.strictObject({
    memberIds: z.array(z.string().regex(ID)).min(1).max(MAX_RECIPIENTS),
    subject: z.string().min(1).max(MAX_TITLE_LENGTH),
    text: z.string().min(1).max(MAX_REPORT_LENGTH),
  }),
  summary: (p: { boardId: string; recipients: string }, b: { memberIds: string[] }) =>
    `Envoyer ce courriel à ${b.memberIds.length} membre${b.memberIds.length > 1 ? "s" : ""} du board : ${p.recipients}`,
});

// ── Lectures de contrôle ─────────────────────────────────────────────────────────────────

function encryptedRefusal(tc: ToolContext): ToolError {
  return new ToolError(
    "encrypted_board",
    tc.user.locale === "en"
      ? "This board is encrypted: nothing is published from or to it by the assistant."
      : "Ce board est chiffré : l'assistant n'y publie rien et n'en lit rien.",
    "denied",
  );
}

/** Refuse un corps qui vient d'un board chiffré (la ressource elle-même ou son board). */
export function assertNotEncrypted(body: unknown, raw: unknown, tc: ToolContext): void {
  for (const value of [body, raw, isRecord(body) ? body.board : undefined, isRecord(raw) ? raw.board : undefined]) {
    if (isRecord(value) && isEncrypted(value)) throw encryptedRefusal(tc);
  }
}

const UPSTREAM_INVALID = () =>
  new ToolError("upstream_invalid", "La réponse d'Orqea est inattendue : la proposition ne peut pas être préparée.", "error");

/** Une proposition attend le clic de l'utilisateur : hors conversation, personne ne la confirmerait. */
function assertConversation(tc: ToolContext): void {
  if (tc.trigger === "chat") return;
  throw new ToolError(
    "not_allowed",
    tc.user.locale === "en"
      ? "A proposal needs the user's confirmation: it is only available in a conversation."
      : "Une proposition attend la confirmation de l'utilisateur : elle n'existe qu'en conversation.",
    "denied",
  );
}

/**
 * SEC-10 : un texte à publier ne porte ni lien hors d'Orqea ni image. Il n'est jamais retouché : s'il
 * ne passe pas tel quel le filtre de sortie du socle, la proposition est refusée et le modèle corrige.
 */
function assertPublishable(tc: ToolContext, ...texts: string[]): void {
  if (texts.every((text) => sanitizeModelText(text, tc.links) === text)) return;
  throw new ToolError(
    "foreign_link",
    tc.user.locale === "en"
      ? "The text contains a link outside Orqea or an image: remove it, then propose again."
      : "Le texte contient un lien hors d'Orqea ou une image : retirez-le, puis proposez à nouveau.",
    "invalid_input",
  );
}

/** Le corps d'une proposition est borné en octets (`@pod/proposals`) : un texte trop long est refusé proprement. */
function assertFits(body: Record<string, unknown>, tc: ToolContext): void {
  if (Buffer.byteLength(JSON.stringify(body), "utf8") <= MAX_PROPOSAL_BODY_BYTES) return;
  throw new ToolError(
    "too_long",
    tc.user.locale === "en"
      ? `Text too long to be proposed (${MAX_PROPOSAL_BODY_BYTES / 1000} KB at most): shorten it.`
      : `Texte trop long pour être proposé (${MAX_PROPOSAL_BODY_BYTES / 1000} Ko au plus) : raccourcissez-le.`,
    "invalid_input",
  );
}

function clip(value: string, max: number): string {
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Noms des destinataires, bornés pour tenir dans le résumé de la carte de confirmation. */
function recipientList(names: readonly string[], budget: number): string {
  const all = names.join(", ");
  if (all.length <= budget) return all;
  const reserve = 24; // « … et 49 autres »
  const shown: string[] = [];
  let length = 0;
  for (const name of names) {
    const add = (shown.length > 0 ? 2 : 0) + name.length;
    if (length + add > budget - reserve) break;
    shown.push(name);
    length += add;
  }
  const rest = names.length - shown.length;
  return `${shown.join(", ")} … et ${rest} autre${rest > 1 ? "s" : ""}`;
}

// ── Outils ───────────────────────────────────────────────────────────────────────────────

export type PublicationProposalToolName = "propose_comment" | "propose_report_card" | "propose_email_members";

export const proposeCommentTool = defineTool({
  name: "propose_comment",
  level: "propose",
  activity: { fr: "prépare la publication en commentaire…", en: "is preparing the comment…" },
  description:
    "Propose de publier un texte en commentaire d'une carte. Rien n'est publié : l'utilisateur voit le texte exact et confirme ou annule.",
  input: z.strictObject({
    taskId: idInput("Carte sur laquelle publier le texte en commentaire."),
    text: exactText(MAX_COMMENT_LENGTH, "Texte exact du commentaire (Markdown)."),
  }),
  async handler(input, tc): Promise<{ proposal: Proposal }> {
    assertConversation(tc);
    assertPublishable(tc, input.text);
    const taskId = String(input.taskId);
    const body = await tc.orqea.get("getTask", { taskId });
    const raw: unknown = isRecord(body) && isRecord(body.task) ? body.task : isRecord(body) && isRecord(body.card) ? body.card : body;
    assertNotEncrypted(body, raw, tc);
    const title = isRecord(raw) ? str(pick(raw, "title", "name")) : null;
    if (title === null) throw UPSTREAM_INVALID();
    const commentBody = { text: input.text };
    assertFits(commentBody, tc);
    const proposal = buildProposal(COMMENT_CREATE, {
      agentId: tc.agentId,
      tool: "propose_comment",
      params: { taskId, taskTitle: clip(title, MAX_NAME_LENGTH) },
      body: commentBody,
      locale: tc.user.locale,
      now: tc.now,
    });
    return { proposal };
  },
});

export const proposeReportCardTool = defineTool({
  name: "propose_report_card",
  level: "propose",
  activity: { fr: "prépare la carte « Compte rendu »…", en: "is preparing the report card…" },
  description:
    "Propose de créer une carte « Compte rendu » dans une liste d'un board, avec le texte en description. Rien n'est créé sans confirmation de l'utilisateur.",
  input: z.strictObject({
    boardId: idInput("Board où créer la carte « Compte rendu »."),
    listId: idInput("Liste de ce board où déposer la carte."),
    title: exactText(MAX_TITLE_LENGTH, "Titre de la carte."),
    text: exactText(MAX_REPORT_LENGTH, "Texte exact du compte rendu, en description de la carte (Markdown)."),
  }),
  async handler(input, tc): Promise<{ proposal: Proposal }> {
    assertConversation(tc);
    assertPublishable(tc, input.title, input.text);
    const boardId = String(input.boardId);
    const listId = String(input.listId);
    const body = await tc.orqea.get("listLists", { boardId });
    assertNotEncrypted(body, undefined, tc);
    if (!isRecord(body) && !Array.isArray(body)) throw UPSTREAM_INVALID();
    const list = asList(body, "lists", "columns").find((l) => String(idOf(pick(l, "id", "list_id", "listId"))) === listId);
    if (!list) throw new ToolError("not_found", "Liste introuvable sur ce board.", "not_found");
    const listName = clip(str(pick(list, "title", "name")) ?? listId, MAX_NAME_LENGTH);
    const cardBody = { boardId, listId, title: input.title, description: input.text };
    assertFits(cardBody, tc);
    const proposal = buildProposal(REPORT_CARD_CREATE, {
      agentId: tc.agentId,
      tool: "propose_report_card",
      params: { listName },
      body: cardBody,
      locale: tc.user.locale,
      now: tc.now,
    });
    return { proposal };
  },
});

export const proposeEmailMembersTool = defineTool({
  name: "propose_email_members",
  level: "propose",
  activity: { fr: "prépare l'envoi aux membres du board…", en: "is preparing the email to board members…" },
  description:
    "Propose d'envoyer le texte par courriel à des membres du board, désignés par leur identifiant (jamais une adresse). " +
    "Les identifiants viennent du cadre de la demande ou d'un résultat d'outil (par exemple `actors` de collect_activity). " +
    "Rien n'est envoyé sans confirmation ; l'utilisateur voit le texte exact et les destinataires.",
  input: z.strictObject({
    boardId: idInput("Board dont les membres recevront le courriel."),
    memberIds: z
      .array(z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().max(320)]))
      .min(1)
      .max(MAX_RECIPIENTS)
      .describe("Membres du board destinataires, désignés par leur identifiant numérique (jamais une adresse)."),
    subject: exactText(MAX_TITLE_LENGTH, "Objet du courriel."),
    text: exactText(MAX_REPORT_LENGTH, "Texte exact du courriel (Markdown)."),
  }),
  async handler(input, tc): Promise<{ proposal: Proposal }> {
    assertConversation(tc);
    assertPublishable(tc, input.subject, input.text);
    const boardId = String(input.boardId);
    const memberIds: string[] = [];
    for (const raw of input.memberIds) {
      if (typeof raw === "string" && LOOKS_LIKE_ADDRESS.test(raw)) {
        throw new ToolError(
          "invalid_recipients",
          "Les destinataires sont des membres du board désignés par leur identifiant, jamais une adresse.",
          "invalid_input",
        );
      }
      const memberId = String(raw);
      if (!ID.test(memberId)) {
        throw new ToolError("invalid_recipients", "memberIds ne contient que des identifiants numériques.", "invalid_input");
      }
      if (memberIds.includes(memberId)) {
        throw new ToolError("invalid_recipients", "Un destinataire figure deux fois.", "invalid_input");
      }
      memberIds.push(memberId);
    }

    const body = await tc.orqea.get("listBoardMembers", { boardId });
    assertNotEncrypted(body, undefined, tc);
    if (!isRecord(body) && !Array.isArray(body)) throw UPSTREAM_INVALID();
    const names = new Map<string, string>();
    for (const member of asList(body, "members", "users")) {
      const memberId = idOf(pick(member, "id", "user_id", "userId"));
      const name = personName(member);
      if (memberId !== null && name !== null) names.set(String(memberId), clip(name, MAX_NAME_LENGTH));
    }
    const strangers = memberIds.filter((m) => !names.has(m));
    if (strangers.length > 0) {
      throw new ToolError(
        "invalid_recipients",
        `Ces destinataires ne sont pas membres du board : ${strangers.join(", ")}.`,
        "invalid_input",
      );
    }
    const emailBody = { memberIds, subject: input.subject, text: input.text };
    assertFits(emailBody, tc);
    const prefix = MEMBER_EMAIL_SEND.summary({ boardId, recipients: "" }, emailBody, tc.user.locale);
    const recipients = recipientList(
      memberIds.map((m) => names.get(m) ?? m),
      MAX_SUMMARY_LENGTH - prefix.length,
    );
    const proposal = buildProposal(MEMBER_EMAIL_SEND, {
      agentId: tc.agentId,
      tool: "propose_email_members",
      params: { boardId, recipients },
      body: emailBody,
      locale: tc.user.locale,
      now: tc.now,
    });
    return { proposal };
  },
});

/** Les trois outils de proposition de publication (Écho V2), dans `createDefaultRegistry`. */
export const PUBLICATION_PROPOSAL_TOOLS = [proposeCommentTool, proposeReportCardTool, proposeEmailMembersTool] as const;
