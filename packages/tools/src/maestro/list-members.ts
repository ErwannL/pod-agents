import { z } from "zod";
import { failureFromError, isFailure, openBoard, parseMembers, type MemberInfo } from "./board-data.ts";
import { defineMaestroTool, type ToolFailure } from "./ports.ts";
import { ROUTES } from "./routes.ts";

export const listMembersSchema = z
  .object({
    boardId: z.number().int().positive().describe("Identifiant du board (voir list_boards)."),
  })
  .strict();

export interface ListMembersResult {
  readonly ok: true;
  readonly now: string;
  readonly board: { readonly id: number; readonly title: string };
  /** Id et nom seulement : l'adresse e-mail est retirée même si Orqea la renvoie. */
  readonly members: readonly MemberInfo[];
}

export const listMembers = defineMaestroTool({
  name: "list_members",
  level: "read",
  description:
    "Membres d'un board, propriétaire compris : id et nom seulement (jamais l'adresse e-mail). " +
    "Utilisez ces ids pour assigner une carte ou désigner le destinataire d'une règle. Board hors droits : not_found.",
  schema: listMembersSchema,
  handler: async (input, ctx): Promise<ListMembersResult | ToolFailure> => {
    const opened = await openBoard(ctx, input.boardId);
    if (isFailure(opened)) return opened;
    let body: unknown;
    try {
      body = await ctx.orqea.get(ROUTES.members(input.boardId));
    } catch (err) {
      return failureFromError(err, ctx);
    }
    return { ok: true, now: ctx.now().toISOString(), board: opened.board, members: parseMembers(body) };
  },
});
