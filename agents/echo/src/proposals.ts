/**
 * Écho V2 — diffusion confirmée.
 *
 * Trois outils de niveau `propose` : ils ne font qu'une proposition « Confirmer / Annuler »
 * qui porte l'appel exact, le texte exact et les destinataires. Le Pod n'écrit jamais dans
 * Orqea : c'est le front qui exécute l'appel, avec le jeton de l'utilisateur, s'il confirme
 * (cahier commun : SEC-08 ; packages/proposals).
 *
 * Avant de proposer, chaque outil vérifie en lecture que la cible est accessible (sinon
 * `not_found`, SEC-05). Les destinataires d'un courriel sont des membres du board désignés
 * par leur id : aucune adresse n'est acceptée, ni dans le schéma, ni dans les valeurs.
 */

import type {
  OrqeaResponse,
  Proposal,
  ProposalRecipient,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from "./socle.js";
import { verifyEchoOutput, type VerificationResult } from "./verifier/index.js";

export const MAX_COMMENT_LENGTH = 10_000;
export const MAX_REPORT_LENGTH = 20_000;
export const MAX_TITLE_LENGTH = 200;
export const MAX_RECIPIENTS = 50;
const ORQEA_TIMEOUT_MS = 10_000;

const ID_PATTERN = "^[1-9][0-9]{0,19}$";
const ID = new RegExp(ID_PATTERN);

/** Proposition d'Écho : celle du socle, plus le résultat du vérificateur sur le texte proposé. */
export type EchoProposal = Proposal & {
  readonly verification?: Pick<VerificationResult, "ok" | "issues">;
};

const idSchema = (description: string) => ({ type: "string", pattern: ID_PATTERN, description }) as const;
const textSchema = (max: number, description: string) =>
  ({ type: "string", minLength: 1, maxLength: max, description }) as const;

export const proposeCommentSchema = {
  type: "object",
  properties: {
    taskId: idSchema("Carte sur laquelle publier le texte en commentaire."),
    text: textSchema(MAX_COMMENT_LENGTH, "Texte exact du commentaire (Markdown)."),
  },
  required: ["taskId", "text"],
  additionalProperties: false,
} as const;

export const proposeReportCardSchema = {
  type: "object",
  properties: {
    boardId: idSchema("Board où créer la carte « Compte rendu »."),
    listId: idSchema("Liste de ce board où déposer la carte."),
    title: textSchema(MAX_TITLE_LENGTH, "Titre de la carte."),
    text: textSchema(MAX_REPORT_LENGTH, "Texte exact du compte rendu, en description de la carte (Markdown)."),
  },
  required: ["boardId", "listId", "title", "text"],
  additionalProperties: false,
} as const;

export const proposeEmailMembersSchema = {
  type: "object",
  properties: {
    boardId: idSchema("Board dont les membres recevront le courriel."),
    memberIds: {
      type: "array",
      items: idSchema("Identifiant d'un membre du board."),
      minItems: 1,
      maxItems: MAX_RECIPIENTS,
      uniqueItems: true,
      description: "Membres du board destinataires, désignés par leur identifiant.",
    },
    subject: textSchema(MAX_TITLE_LENGTH, "Objet du courriel."),
    text: textSchema(MAX_REPORT_LENGTH, "Texte exact du courriel (Markdown)."),
  },
  required: ["boardId", "memberIds", "subject", "text"],
  additionalProperties: false,
} as const;

// ── Validation ───────────────────────────────────────────────────────────────────────────

const invalid = (message: string): ToolResult<never> => ({ ok: false, error: { code: "invalid_argument", message } });
const notFound = (message: string): ToolResult<never> => ({ ok: false, error: { code: "not_found", message } });

type Fields = Readonly<Record<string, unknown>>;

function objectWithKeys(args: unknown, keys: readonly string[]): Fields | string {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return "Les arguments doivent être un objet.";
  for (const key of Object.keys(args)) {
    if (!keys.includes(key)) return `Argument inconnu : ${key.slice(0, 40)}.`;
  }
  return args as Fields;
}

function idField(fields: Fields, key: string): string | null {
  const value = fields[key];
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && ID.test(value) ? value : null;
}

function textField(fields: Fields, key: string, max: number): string | null {
  const value = fields[key];
  if (typeof value !== "string") return null;
  return value.trim().length > 0 && value.length <= max ? value : null;
}

/** Propositions : à la demande seulement, jamais sous un déclencheur différé. */
function refuseOutsideChat(ctx: ToolContext): ToolResult<never> | null {
  return ctx.run && ctx.run.trigger !== "chat"
    ? invalid("Les propositions de diffusion n'existent qu'à la demande de l'utilisateur.")
    : null;
}

// ── Lectures de contrôle ─────────────────────────────────────────────────────────────────

async function read(ctx: ToolContext, path: string): Promise<OrqeaResponse | ToolResult<never>> {
  let response: OrqeaResponse;
  try {
    response = await ctx.orqea.request({ method: "GET", path, token: ctx.user.podToken, timeoutMs: ORQEA_TIMEOUT_MS });
  } catch {
    return { ok: false, error: { code: "unavailable", message: "Orqea ne répond pas pour le moment : réessayez dans un instant." } };
  }
  if (response.status === 200) return response;
  if (response.status === 401 || response.status === 410) {
    return { ok: false, error: { code: "unauthorized", message: "La session Orqea a expiré : rechargez la page pour continuer." } };
  }
  if (response.status === 403 || response.status === 404) return notFound("Introuvable.");
  return { ok: false, error: { code: "unavailable", message: "Orqea ne répond pas pour le moment : réessayez dans un instant." } };
}

function isFailure(value: OrqeaResponse | ToolResult<never>): value is ToolResult<never> {
  return "ok" in value;
}

function record(value: unknown): Fields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : null;
}

function namedItems(body: unknown, key: string): Array<{ id: string; name: string }> | null {
  const items = record(body)?.[key];
  if (!Array.isArray(items)) return null;
  const out: Array<{ id: string; name: string }> = [];
  for (const item of items) {
    const r = record(item);
    const id = r ? idField(r, "id") : null;
    const name = r?.["name"];
    if (id === null || typeof name !== "string") return null;
    out.push({ id, name: name.slice(0, 120) });
  }
  return out;
}

const UPSTREAM_INVALID: ToolResult<never> = {
  ok: false,
  error: { code: "upstream_invalid", message: "La réponse d'Orqea est inattendue : la proposition ne peut pas être préparée." },
};

function withVerification(proposal: Proposal, ctx: ToolContext): EchoProposal {
  if (!ctx.run) return proposal;
  const { ok, issues } = verifyEchoOutput({
    text: proposal.preview.text,
    toolCalls: ctx.run.toolCalls,
    publicOrigin: ctx.orqea.publicOrigin,
  });
  return { ...proposal, verification: { ok, issues } };
}

// ── Outils ───────────────────────────────────────────────────────────────────────────────

export async function proposeComment(args: unknown, ctx: ToolContext): Promise<ToolResult<EchoProposal>> {
  const refused = refuseOutsideChat(ctx);
  if (refused) return refused;
  const fields = objectWithKeys(args, ["taskId", "text"]);
  if (typeof fields === "string") return invalid(fields);
  const taskId = idField(fields, "taskId");
  const text = textField(fields, "text", MAX_COMMENT_LENGTH);
  if (taskId === null) return invalid("taskId doit être un identifiant numérique de carte.");
  if (text === null) return invalid(`Le texte du commentaire est vide ou dépasse ${MAX_COMMENT_LENGTH} caractères.`);

  const response = await read(ctx, `/api/mcp/tasks/${taskId}`);
  if (isFailure(response)) {
    return response.ok === false && response.error.code === "not_found" ? notFound("Carte introuvable.") : response;
  }
  const task = record(record(response.body)?.["task"]);
  const title = task?.["title"];
  if (typeof title !== "string") return UPSTREAM_INVALID;

  return {
    ok: true,
    data: withVerification(
      {
        kind: "proposal",
        tool: "propose_comment",
        agentId: "echo",
        summary: `Publier ce texte en commentaire de la carte « ${title.slice(0, 120)} »`,
        call: { method: "POST", path: `/api/mcp/tasks/${taskId}/comments`, body: { text } },
        preview: { text, target: { kind: "task", id: taskId, name: title.slice(0, 120) } },
      },
      ctx,
    ),
  };
}

export async function proposeReportCard(args: unknown, ctx: ToolContext): Promise<ToolResult<EchoProposal>> {
  const refused = refuseOutsideChat(ctx);
  if (refused) return refused;
  const fields = objectWithKeys(args, ["boardId", "listId", "title", "text"]);
  if (typeof fields === "string") return invalid(fields);
  const boardId = idField(fields, "boardId");
  const listId = idField(fields, "listId");
  const title = textField(fields, "title", MAX_TITLE_LENGTH);
  const text = textField(fields, "text", MAX_REPORT_LENGTH);
  if (boardId === null || listId === null) return invalid("boardId et listId doivent être des identifiants numériques.");
  if (title === null) return invalid(`Le titre est vide ou dépasse ${MAX_TITLE_LENGTH} caractères.`);
  if (text === null) return invalid(`Le texte est vide ou dépasse ${MAX_REPORT_LENGTH} caractères.`);

  const response = await read(ctx, `/api/mcp/boards/${boardId}/lists`);
  if (isFailure(response)) {
    return response.ok === false && response.error.code === "not_found" ? notFound("Board introuvable.") : response;
  }
  const lists = namedItems(response.body, "lists");
  if (lists === null) return UPSTREAM_INVALID;
  const list = lists.find((l) => l.id === listId);
  if (!list) return notFound("Liste introuvable sur ce board.");

  return {
    ok: true,
    data: withVerification(
      {
        kind: "proposal",
        tool: "propose_report_card",
        agentId: "echo",
        summary: `Créer la carte « ${title} » dans la liste « ${list.name} »`,
        call: { method: "POST", path: "/api/mcp/tasks", body: { boardId, listId, title, description: text } },
        preview: { text, title, target: { kind: "list", id: listId, name: list.name } },
      },
      ctx,
    ),
  };
}

const LOOKS_LIKE_ADDRESS = /@|mailto:/i;

export async function proposeEmailMembers(args: unknown, ctx: ToolContext): Promise<ToolResult<EchoProposal>> {
  const refused = refuseOutsideChat(ctx);
  if (refused) return refused;
  const fields = objectWithKeys(args, ["boardId", "memberIds", "subject", "text"]);
  if (typeof fields === "string") return invalid(fields);
  const boardId = idField(fields, "boardId");
  if (boardId === null) return invalid("boardId doit être un identifiant numérique de board.");
  const rawIds = fields["memberIds"];
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_RECIPIENTS) {
    return invalid(`memberIds doit lister de 1 à ${MAX_RECIPIENTS} membres du board.`);
  }
  const memberIds: string[] = [];
  for (const raw of rawIds) {
    if (typeof raw === "string" && LOOKS_LIKE_ADDRESS.test(raw)) {
      return invalid("Les destinataires sont des membres du board désignés par leur identifiant, jamais une adresse.");
    }
    const id = typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? String(raw) : raw;
    if (typeof id !== "string" || !ID.test(id)) return invalid("memberIds ne contient que des identifiants numériques.");
    if (memberIds.includes(id)) return invalid("Un destinataire figure deux fois.");
    memberIds.push(id);
  }
  const subject = textField(fields, "subject", MAX_TITLE_LENGTH);
  const text = textField(fields, "text", MAX_REPORT_LENGTH);
  if (subject === null) return invalid(`L'objet est vide ou dépasse ${MAX_TITLE_LENGTH} caractères.`);
  if (text === null) return invalid(`Le texte est vide ou dépasse ${MAX_REPORT_LENGTH} caractères.`);

  const response = await read(ctx, `/api/mcp/boards/${boardId}/members`);
  if (isFailure(response)) {
    return response.ok === false && response.error.code === "not_found" ? notFound("Board introuvable.") : response;
  }
  const members = namedItems(response.body, "members");
  if (members === null) return UPSTREAM_INVALID;
  const byId = new Map(members.map((m) => [m.id, m]));
  const strangers = memberIds.filter((id) => !byId.has(id));
  if (strangers.length > 0) {
    return invalid(`Ces destinataires ne sont pas membres du board : ${strangers.join(", ")}.`);
  }
  const recipients: ProposalRecipient[] = memberIds.map((id) => ({ id, name: byId.get(id)?.name ?? "" }));

  return {
    ok: true,
    data: withVerification(
      {
        kind: "proposal",
        tool: "propose_email_members",
        agentId: "echo",
        summary: `Envoyer ce courriel à ${recipients.length} membre${recipients.length > 1 ? "s" : ""} du board`,
        call: { method: "POST", path: `/api/mcp/boards/${boardId}/member-emails`, body: { memberIds, subject, text } },
        preview: { text, subject, recipients, target: { kind: "board", id: boardId } },
      },
      ctx,
    ),
  };
}

export const proposeCommentTool: ToolDefinition<EchoProposal> = {
  name: "propose_comment",
  level: "propose",
  description:
    "Propose de publier un texte en commentaire d'une carte. Rien n'est publié : l'utilisateur voit le texte exact et confirme ou annule.",
  inputSchema: proposeCommentSchema,
  handler: proposeComment,
};

export const proposeReportCardTool: ToolDefinition<EchoProposal> = {
  name: "propose_report_card",
  level: "propose",
  description:
    "Propose de créer une carte « Compte rendu » dans une liste d'un board, avec le texte en description. Rien n'est créé sans confirmation de l'utilisateur.",
  inputSchema: proposeReportCardSchema,
  handler: proposeReportCard,
};

export const proposeEmailMembersTool: ToolDefinition<EchoProposal> = {
  name: "propose_email_members",
  level: "propose",
  description:
    "Propose d'envoyer le texte par courriel à des membres du board, désignés par leur identifiant (jamais une adresse). Rien n'est envoyé sans confirmation ; l'utilisateur voit le texte exact et les destinataires.",
  inputSchema: proposeEmailMembersSchema,
  handler: proposeEmailMembers,
};

export const echoProposalToolDefinitions: readonly ToolDefinition<EchoProposal>[] = [
  proposeCommentTool,
  proposeReportCardTool,
  proposeEmailMembersTool,
];
