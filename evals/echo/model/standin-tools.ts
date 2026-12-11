/**
 * PROVISOIRE — doublures des outils partagés du socle (`get_task`, `list_boards`,
 * `list_lists`, `list_labels`), pour que le script d'evals avec modèle tourne avant la
 * fusion de `feat/core-socle`. À remplacer par les définitions de `packages/tools`.
 * Elles appellent les routes du faux Orqea avec le jeton du contexte, en lecture seule.
 */

import type { JsonSchemaObject, ToolContext, ToolDefinition, ToolResult } from "../../../agents/echo/src/socle.js";

const ID_PATTERN = "^[1-9][0-9]{0,19}$";

async function getJson(ctx: ToolContext, path: string, notFound: string): Promise<ToolResult<unknown>> {
  try {
    const response = await ctx.orqea.request({ method: "GET", path, token: ctx.user.podToken, timeoutMs: 10_000 });
    if (response.status === 200) return { ok: true, data: response.body };
    if (response.status === 401 || response.status === 410) {
      return { ok: false, error: { code: "unauthorized", message: "La session Orqea a expiré." } };
    }
    if (response.status === 403 || response.status === 404) return { ok: false, error: { code: "not_found", message: notFound } };
    return { ok: false, error: { code: "unavailable", message: "Orqea ne répond pas pour le moment." } };
  } catch {
    return { ok: false, error: { code: "unavailable", message: "Orqea ne répond pas pour le moment." } };
  }
}

function idArg(args: unknown, key: string): string | null {
  if (typeof args !== "object" || args === null) return null;
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== key) return null;
  const value = (args as Record<string, unknown>)[key];
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && new RegExp(ID_PATTERN).test(value) ? value : null;
}

const invalid = (message: string): ToolResult<never> => ({ ok: false, error: { code: "invalid_argument", message } });

const oneId = (key: string, description: string): JsonSchemaObject => ({
  type: "object",
  properties: { [key]: { type: "string", pattern: ID_PATTERN, description } },
  required: [key],
  additionalProperties: false,
});

export const standinTools: readonly ToolDefinition[] = [
  {
    name: "get_task",
    level: "read",
    description: "Détail d'une carte accessible : titre, liste, étiquettes, checklist, commentaires, lien.",
    inputSchema: oneId("taskId", "Identifiant de la carte."),
    handler: async (args, ctx) => {
      const taskId = idArg(args, "taskId");
      if (taskId === null) return invalid("taskId doit être un identifiant numérique.");
      const result = await getJson(ctx, `/api/mcp/tasks/${taskId}`, "Carte introuvable.");
      return result.ok ? { ok: true, data: (result.data as { task: unknown }).task } : result;
    },
  },
  {
    name: "list_boards",
    level: "read",
    description: "Boards accessibles à l'utilisateur, avec le nombre de boards chiffrés exclus.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async (args, ctx) => {
      if (typeof args === "object" && args !== null && Object.keys(args).length > 0) return invalid("Aucun argument attendu.");
      return getJson(ctx, "/api/mcp/boards", "Introuvable.");
    },
  },
  {
    name: "list_lists",
    level: "read",
    description: "Listes d'un board, avec le nombre de cartes ouvertes et la limite de travail en cours.",
    inputSchema: oneId("boardId", "Identifiant du board."),
    handler: async (args, ctx) => {
      const boardId = idArg(args, "boardId");
      if (boardId === null) return invalid("boardId doit être un identifiant numérique.");
      return getJson(ctx, `/api/mcp/boards/${boardId}/lists`, "Board introuvable.");
    },
  },
  {
    name: "list_labels",
    level: "read",
    description: "Étiquettes d'un board.",
    inputSchema: oneId("boardId", "Identifiant du board."),
    handler: async (args, ctx) => {
      const boardId = idArg(args, "boardId");
      if (boardId === null) return invalid("boardId doit être un identifiant numérique.");
      return getJson(ctx, `/api/mcp/boards/${boardId}/labels`, "Board introuvable.");
    },
  },
];
