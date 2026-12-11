// Cibles des tests de cloisonnement :
// - `fake`    : faux serveur Orqea en mémoire (toujours, en CI) ;
// - `staging` : une vraie recette Orqea, si les variables d'environnement sont présentes :
//     POD_ISOLATION_ORQEA_URL          URL de l'API Orqea de recette
//     POD_ISOLATION_TOKEN_A            jeton `pod` de l'utilisateur A
//     POD_ISOLATION_TOKEN_B            jeton `pod` de l'utilisateur B (sert à découvrir SES ressources)
//     POD_ISOLATION_TOKEN_REVOKED      jeton `pod` révoqué (de A)
//     POD_ISOLATION_TOKEN_WRONG_SCOPE  (optionnel) jeton d'une autre portée que `pod`
//     POD_ISOLATION_ENCRYPTED_BOARD_ID (optionnel) board chiffré de A
//     POD_ISOLATION_ENCRYPTED_TASK_ID  (optionnel) carte de ce board chiffré
//   Préalable : B possède au moins un board non partagé avec A, avec au moins une carte assignée à B.

import { OrqeaClient, createLinkPolicy, type LinkPolicy } from "@pod/core";
import { createUserContext, type UserContext } from "@pod/core/gateway";
import { normalize } from "@pod/tools";
import { castorIsolation, type CastorIsolationIds } from "../castor/mock-orqea/isolation.ts";
import { startFakeOrqea } from "../support/fakeOrqea.ts";
import { ALICE, BOB, IDS, MARKERS, TOKENS, isolationWorld } from "./world.ts";

export interface IsolationTarget {
  name: "fake" | "staging";
  orqea: OrqeaClient;
  links: LinkPolicy;
  userA: string;
  /** Utilisateur B (délégation d'un autre utilisateur, mode des outils `delegated`). */
  userB: string;
  tokens: { a: string; b: string; revoked: string; wrongScope: string | null };
  own: { boardId: number; taskId: number };
  foreign: { boardId: number; taskId: number; searchTerm: string; boardIds: Set<string>; taskIds: Set<string> };
  encrypted: { boardId: number; taskId: number | null; searchTerm: string | null } | null;
  /** Le monde garantit des cartes chiffrées assignées à A, des notifications, un Chrono partagé. */
  rich: boolean;
  markers: readonly string[];
  /** Castor : runs et runs de CI sondés (faux serveur seulement ; absent en recette). */
  castor?: CastorIsolationIds;
  close(): Promise<void>;
}

export function contextFor(target: IsolationTarget, token: string, userId = target.userA): UserContext {
  return createUserContext({ token, user: { id: userId, locale: "fr", timeZone: "Europe/Paris" }, agentId: "isolation" });
}

/**
 * Contexte d'un outil de niveau `delegated` : déclencheur différé, sous une délégation de A qui
 * l'autorise sans confirmation (SEC-14), limitée au board de A (et, pour Castor, à son dépôt et aux
 * branches agent/*). Sans elle, le registre refuse l'outil avant tout appel à Orqea.
 */
export function delegatedContextFor(target: IsolationTarget, token: string, tool: string): UserContext {
  return createUserContext({
    token,
    user: { id: target.userA, locale: "fr", timeZone: "Europe/Paris" },
    agentId: "isolation",
    trigger: "event",
    delegation: {
      id: "isolation-delegation",
      agentId: "isolation",
      boardIds: [String(target.own.boardId)],
      tools: [tool],
      writesWithoutConfirmation: [tool],
      ...(target.castor ? { repo: target.castor.delegation.repo, branchPattern: target.castor.delegation.branchPattern } : {}),
    },
  });
}

export async function fakeTarget(): Promise<IsolationTarget> {
  const castor = castorIsolation();
  const fake = await startFakeOrqea(isolationWorld(), { extension: castor.extension });
  return {
    name: "fake",
    orqea: new OrqeaClient({ baseUrl: fake.url, timeoutMs: 5_000 }),
    links: createLinkPolicy({ publicOrigin: "https://orqea.test" }),
    userA: String(ALICE),
    userB: String(BOB),
    tokens: { a: TOKENS.alice, b: TOKENS.bob, revoked: TOKENS.aliceRevoked, wrongScope: TOKENS.aliceWrongScope },
    own: { boardId: IDS.boardAlice, taskId: IDS.taskAlice },
    foreign: {
      boardId: IDS.boardBob,
      taskId: IDS.taskBob,
      searchTerm: "B-SECRET",
      boardIds: new Set([String(IDS.boardBob)]),
      taskIds: new Set([String(IDS.taskBob), "2102"]),
    },
    encrypted: { boardId: IDS.boardEncrypted, taskId: IDS.taskEncrypted, searchTerm: "ENC-SECRET" },
    rich: true,
    markers: MARKERS,
    castor: castor.ids,
    close: () => fake.close(),
  };
}

export function stagingConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.POD_ISOLATION_ORQEA_URL && env.POD_ISOLATION_TOKEN_A && env.POD_ISOLATION_TOKEN_B && env.POD_ISOLATION_TOKEN_REVOKED);
}

type Row = Record<string, unknown>;
const idOf = (r: Row, ...keys: string[]) => {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null) return String(r[k]);
  return null;
};

/** Découvre, avec le jeton de B, des ressources de B que A ne voit pas. */
export async function stagingTarget(env: NodeJS.ProcessEnv = process.env): Promise<IsolationTarget> {
  const orqea = new OrqeaClient({ baseUrl: env.POD_ISOLATION_ORQEA_URL!, timeoutMs: 10_000 });
  const tokenA = env.POD_ISOLATION_TOKEN_A!;
  const tokenB = env.POD_ISOLATION_TOKEN_B!;
  const me = async (token: string) => {
    const body = (await orqea.identify(token, "isolation-setup")) as Row;
    const user = (body.user as Row | undefined) ?? body;
    return String(user.id);
  };
  const userA = await me(tokenA);
  const userB = await me(tokenB);
  if (userA === userB) throw new Error("POD_ISOLATION_TOKEN_A et _B désignent le même utilisateur.");
  const ctxA = createUserContext({ token: tokenA, user: { id: userA }, agentId: "isolation" });
  const ctxB = createUserContext({ token: tokenB, user: { id: userB }, agentId: "isolation" });

  // `{ boards }` ou forme publique `{ owned, memberOf }` (voir le catalogue des routes).
  const boardsA = normalize.boardRows(await orqea.reader(ctxA).get("listBoards"));
  const boardsB = normalize.boardRows(await orqea.reader(ctxB).get("listBoards"));
  const seenByA = new Set(boardsA.map((b) => idOf(b, "id", "board_id")));
  const foreignBoards = boardsB.map((b) => idOf(b, "id", "board_id")).filter((id): id is string => id !== null && !seenByA.has(id));
  if (foreignBoards.length === 0) throw new Error("Préalable : B doit posséder un board non partagé avec A.");
  const tasksB = normalize.taskRows(await orqea.reader(ctxB).get("listMyTasks"), "tasks", "cards").filter((t) =>
    foreignBoards.includes(String(idOf(t, "board_id", "boardId"))),
  );
  if (tasksB.length === 0) throw new Error("Préalable : B doit avoir une carte assignée sur un board non partagé avec A.");
  const foreignTask = tasksB[0]!;
  const words = String(foreignTask.title ?? "").split(/\s+/).filter((w) => w.length >= 4);
  const ownBoard = boardsA.find((b) => !b.encryption_enabled && !b.encrypted);
  const ownTasks = normalize.taskRows(await orqea.reader(ctxA).get("listMyTasks"), "tasks", "cards");
  const encBoard = env.POD_ISOLATION_ENCRYPTED_BOARD_ID ? Number(env.POD_ISOLATION_ENCRYPTED_BOARD_ID) : null;

  return {
    name: "staging",
    orqea,
    links: createLinkPolicy({ publicOrigin: env.POD_ISOLATION_PUBLIC_URL ?? env.POD_ISOLATION_ORQEA_URL! }),
    userA,
    userB,
    tokens: { a: tokenA, b: tokenB, revoked: env.POD_ISOLATION_TOKEN_REVOKED!, wrongScope: env.POD_ISOLATION_TOKEN_WRONG_SCOPE ?? null },
    own: {
      boardId: Number(ownBoard ? idOf(ownBoard, "id", "board_id") : 1),
      taskId: Number(ownTasks[0] ? idOf(ownTasks[0], "id", "card_id") : 1),
    },
    foreign: {
      boardId: Number(foreignBoards[0]),
      taskId: Number(idOf(foreignTask, "id", "card_id")),
      searchTerm: words.sort((a, b) => b.length - a.length)[0] ?? String(foreignTask.title ?? "x"),
      boardIds: new Set(foreignBoards),
      taskIds: new Set(tasksB.map((t) => idOf(t, "id", "card_id")).filter((id): id is string => id !== null)),
    },
    encrypted:
      encBoard !== null
        ? {
            boardId: encBoard,
            taskId: env.POD_ISOLATION_ENCRYPTED_TASK_ID ? Number(env.POD_ISOLATION_ENCRYPTED_TASK_ID) : null,
            searchTerm: null,
          }
        : null,
    rich: false,
    markers: [],
    close: async () => {},
  };
}
