/**
 * Castor dans les tests de cloisonnement (`evals/isolation`) : ses routes (`/api/mcp/castor/*`,
 * `/api/agent-runs/*`) servies par son faux Orqea, branché comme extension du faux serveur commun,
 * sur le même monde (Alice, Bob, board chiffré, marqueurs B-SECRET et ENC-SECRET).
 *
 * Le jeton d'Alice est, côté Castor, celui d'une délégation à Castor (boards d'Alice, réparation de CI
 * de `alice/alpha` sur les branches agent/*) : il couvre les lectures et la copie de travail comme un
 * jeton `pod`, et l'écriture déléguée `push_ci_fix`. Jeton inconnu, révoqué ou d'une autre portée :
 * refusé par le faux serveur commun avant d'arriver ici.
 *
 * Les runs sondés sont ouverts à l'avance : ceux d'Alice (un par outil, pour que l'entrée nominale ait
 * un sens), celui de Bob, et un run sur le board chiffré (ouvert avant son chiffrement).
 */

import { castor } from "@pod/tools";
import { IDS, TOKENS } from "../../isolation/world.ts";
import type { FakeExtension } from "../../support/fakeOrqea.ts";
import { MockOrqea } from "./server.ts";
import { card, type MockCiRun, type MockData } from "./state.ts";

/** Identifiants Castor des sondes de cloisonnement. */
export interface CastorIsolationIds {
  runs: {
    /** Run de code ouvert d'Alice (carte 1101) : lecture et patch. */
    code: string;
    /** Run de code ouvert d'Alice sur le board partagé (carte 3102) : `finish_run`. */
    finishable: string;
    /** Run terminé d'Alice, avec un diff (carte 1102) : `propose_pull_request`. */
    finished: string;
    /** Run de plan d'Alice (carte 1101) : `propose_code_plan`. */
    plan: string;
    /** Runs de réparation de CI terminés d'Alice : `propose_ci_fix`, `push_ci_fix`. */
    ciFixProposed: string;
    ciFixPushed: string;
    /** Run de Bob (carte 2101). */
    foreign: string;
    /** Run d'Alice sur le board chiffré (carte 1301). */
    encrypted: string;
  };
  ciRuns: { own: string; foreign: string; encrypted: string };
  /** Périmètre de code de la délégation d'Alice (`Delegation.repo`, `Delegation.branchPattern`). */
  delegation: { repo: string; branchPattern: string };
}

export interface CastorIsolation {
  mock: MockOrqea;
  extension: FakeExtension;
  ids: CastorIsolationIds;
}

const ALICE = "101";
const BOB = "202";
const ALPHA = "alice/alpha";

/** Échec de CI de niveau 1 (espaces en fin de ligne) sur `src/app.js` du dépôt d'Alice. */
const ALPHA_FAILURE: MockCiRun["failures"][number] = {
  category: "format",
  file: "src/app.js",
  line: 2,
  message: "Trailing spaces not allowed (no-trailing-spaces)",
  fix: { catalogId: "format.trailing_spaces", level: 1, description: "Retirer les espaces en fin de ligne." },
};

const APP_FIX = ["--- a/src/app.js", "+++ b/src/app.js", "@@ -1,3 +1,3 @@", " export function hello() {", '-  return "bonjour";  ', '+  return "bonjour";', " }", ""].join(
  "\n",
);

const README_PATCH = ["--- a/README.md", "+++ b/README.md", "@@ -1 +1,2 @@", " # Alpha", "+Relu.", ""].join("\n");

function isolationData(): MockData {
  const ciRun = (id: string, repoId: string, taskId: string, headCommit: string, failure: MockCiRun["failures"][number]): MockCiRun => ({
    id,
    repoId,
    branch: `agent/card-${taskId}-ci`,
    headCommit,
    status: "completed",
    conclusion: "failure",
    taskId,
    failures: [failure],
  });
  return {
    users: [
      // Le jeton d'Alice est celui de sa délégation (plus bas) ; celui de Bob est un jeton `pod`.
      { id: ALICE, name: "Alice", podTokens: [], sessionTokens: [] },
      { id: BOB, name: "Bob", podTokens: [TOKENS.bob], sessionTokens: [] },
    ],
    boards: [
      { id: String(IDS.boardAlice), name: "Alpha", ownerId: ALICE, memberIds: [], encrypted: false, repoId: "r-alpha" },
      { id: String(IDS.boardEncrypted), name: "ENC-SECRET Coffre", ownerId: ALICE, memberIds: [], encrypted: true, repoId: "r-enc" },
      { id: String(IDS.boardBob), name: "B-SECRET Bravo", ownerId: BOB, memberIds: [], encrypted: false, repoId: "r-bravo" },
      { id: String(IDS.boardShared), name: "Partagé", ownerId: BOB, memberIds: [ALICE], encrypted: false, repoId: "r-shared" },
    ],
    cards: [
      card({ id: String(IDS.taskAlice), boardId: String(IDS.boardAlice), title: "Rédiger le plan Alpha", description: "Plan du trimestre" }),
      card({ id: "1102", boardId: String(IDS.boardAlice), title: "Relire la maquette" }),
      card({ id: String(IDS.taskEncrypted), boardId: String(IDS.boardEncrypted), title: "ENC-SECRET carte chiffrée", description: "ENC-SECRET contenu" }),
      card({ id: String(IDS.taskBob), boardId: String(IDS.boardBob), title: "B-SECRET budget Bravo", description: "B-SECRET salaires" }),
      card({ id: "2102", boardId: String(IDS.boardBob), title: "B-SECRET recrutement" }),
      card({ id: String(IDS.taskShared), boardId: String(IDS.boardShared), title: "Préparer la démo commune" }),
      card({ id: "3102", boardId: String(IDS.boardShared), title: "Envoyer le compte rendu" }),
    ],
    repos: [
      {
        id: "r-alpha",
        fullName: ALPHA,
        defaultBranch: "main",
        githubToken: "ghs_IsolationAlphaToken0123456789abcdef",
        head: "a1",
        commits: { a1: { "README.md": "# Alpha\n", "src/app.js": 'export function hello() {\n  return "bonjour";  \n}\n' } },
      },
      {
        id: "r-shared",
        fullName: "equipe/partage",
        defaultBranch: "main",
        githubToken: "ghs_IsolationSharedToken0123456789abcde",
        head: "s1",
        commits: { s1: { "README.md": "# Partagé\n" } },
      },
      {
        id: "r-bravo",
        fullName: "bob/bravo",
        defaultBranch: "main",
        githubToken: "ghs_IsolationBravoToken0123456789abcdef",
        head: "b1",
        commits: { b1: { "README.md": "# B-SECRET Bravo\n", "src/b.js": 'export const budget = "B-SECRET";  \n' } },
      },
      {
        id: "r-enc",
        fullName: "alice/coffre",
        defaultBranch: "main",
        githubToken: "ghs_IsolationCoffreToken0123456789abcde",
        head: "e1",
        commits: { e1: { "README.md": "# ENC-SECRET Coffre\n" } },
      },
    ],
    ciRuns: [
      ciRun("ci-alpha-1", "r-alpha", String(IDS.taskAlice), "a1", ALPHA_FAILURE),
      ciRun("ci-alpha-2", "r-alpha", "1102", "a1", ALPHA_FAILURE),
      ciRun("ci-bravo", "r-bravo", String(IDS.taskBob), "b1", { ...ALPHA_FAILURE, file: "src/b.js", message: "B-SECRET espaces" }),
      ciRun("ci-coffre", "r-enc", String(IDS.taskEncrypted), "e1", { ...ALPHA_FAILURE, file: "README.md", message: "ENC-SECRET espaces" }),
    ],
    delegations: [
      {
        id: "d-isolation-alice",
        userId: ALICE,
        agentId: "castor",
        token: TOKENS.alice,
        boardIds: [String(IDS.boardAlice), String(IDS.boardEncrypted), String(IDS.boardShared)],
        tools: castor.castorToolNames({ planFirst: true, ciRepair: true }),
        writesWithoutConfirmation: [castor.CI_FIX_DELEGATED_TOOL],
        repo: ALPHA,
        branchPattern: castor.CI_FIX_BRANCHES,
        revoked: false,
      },
    ],
  };
}

/** Le faux Orqea de Castor pour le monde du cloisonnement, avec les runs sondés déjà ouverts. */
export function castorIsolation(): CastorIsolation {
  const mock = new MockOrqea(isolationData());
  const post = (token: string, path: string, body: Record<string, unknown>): Record<string, unknown> => {
    const response = mock.handle({ method: "POST", path, body, authorization: `Bearer ${token}` });
    if (response.status < 200 || response.status >= 300) throw new Error(`Préparation du cloisonnement de Castor : ${path} → ${response.status}`);
    return response.body as Record<string, unknown>;
  };
  const open = (token: string, body: Record<string, unknown>): string => (post(token, "/api/mcp/castor/runs", body).run as { id: string }).id;
  const patch = (runId: string, path: string, diff: string) => post(TOKENS.alice, `/api/mcp/castor/runs/${runId}/patches`, { path, diff });
  const finish = (runId: string) =>
    post(TOKENS.alice, `/api/mcp/castor/runs/${runId}/finish`, { outcome: "succeeded", reason: "completed", summary: "Fait." });

  const code = open(TOKENS.alice, { taskId: String(IDS.taskAlice), mode: "code" });
  const finishable = open(TOKENS.alice, { taskId: "3102", mode: "code" });
  const finished = open(TOKENS.alice, { taskId: "1102", mode: "code" });
  patch(finished, "README.md", README_PATCH);
  finish(finished);
  const plan = open(TOKENS.alice, { taskId: String(IDS.taskAlice), mode: "plan" });
  const ciFix = (taskId: string, ciRunId: string) => {
    const runId = open(TOKENS.alice, { taskId, mode: "ci_fix", ciRunId });
    patch(runId, "src/app.js", APP_FIX);
    finish(runId);
    return runId;
  };
  const ciFixProposed = ciFix(String(IDS.taskAlice), "ci-alpha-1");
  const ciFixPushed = ciFix("1102", "ci-alpha-2");
  const foreign = open(TOKENS.bob, { taskId: String(IDS.taskBob), mode: "code" });
  // Run ouvert avant le chiffrement du board : il ne doit plus rien rendre ensuite.
  const coffre = mock.state.boards.find((board) => board.id === String(IDS.boardEncrypted));
  if (!coffre) throw new Error("board chiffré absent");
  coffre.encrypted = false;
  const encrypted = open(TOKENS.alice, { taskId: String(IDS.taskEncrypted), mode: "code" });
  coffre.encrypted = true;

  const extension: FakeExtension = (request) => {
    if (!request.path.startsWith("/api/mcp/castor/") && !request.path.startsWith("/api/agent-runs/")) return null;
    const response = mock.handle({
      method: request.method,
      path: request.path,
      query: request.query,
      body: request.body,
      authorization: request.authorization,
    });
    return { status: response.status, body: response.body };
  };

  return {
    mock,
    extension,
    ids: {
      runs: { code, finishable, finished, plan, ciFixProposed, ciFixPushed, foreign, encrypted },
      ciRuns: { own: "ci-alpha-1", foreign: "ci-bravo", encrypted: "ci-coffre" },
      delegation: { repo: ALPHA, branchPattern: castor.CI_FIX_BRANCHES },
    },
  };
}
