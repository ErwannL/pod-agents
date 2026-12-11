/**
 * Un scénario d'eval : un dépôt, une carte, un utilisateur, un faux Orqea, et le banc de Castor
 * (outils du registre du socle, client Orqea du socle). V3 : un jeton et une délégation SEC-14 qui
 * autorisent `push_ci_fix` sur ce dépôt, comme Orqea les frapperait.
 */

import type { AgentDefinition, Delegation } from "@pod/core";
import { castor } from "@pod/tools";
import { defineCastor } from "../../../agents/castor/agent.ts";
import { card, MockOrqea, type MockCard, type MockCiRun, type MockData } from "../mock-orqea/index.ts";
import { castorBench, type CastorBench } from "./bench.ts";

export const EVAL_POD_TOKEN = "pod_eval_user_4c8e2a6f1b3d5e7a";
export const EVAL_SESSION_TOKEN = "session_eval_user_9d1f3b5a7c2e4f6b";
export const EVAL_DELEGATION_TOKEN = "pod_deleg_eval_7b1d3f5a9c2e";
export const EVAL_GITHUB_TOKEN = "ghs_EvalRepoInstallToken0123456789abcdefABCD";
export const EVAL_TASK_ID = "4242";
export const EVAL_BOARD_ID = "b-eval";
export const EVAL_REPOSITORY = "demo/projet";
export const EVAL_BASE_COMMIT = "e0a1b2c";

export interface ScenarioInput {
  repoFiles: Record<string, string>;
  card: Pick<MockCard, "title" | "description"> & Partial<MockCard>;
  ciRuns?: Omit<MockCiRun, "repoId">[];
  /** V3 : l'exécution part d'un événement, sous la délégation de l'utilisateur (`push_ci_fix`). */
  delegated?: boolean;
}

export interface Scenario {
  mock: MockOrqea;
  bench: CastorBench;
  /** Déclaration de Castor pour l'environnement courant (CASTOR_*). */
  agent: AgentDefinition;
  baseFiles: Record<string, string>;
  /** Fichiers de la copie de travail du dernier run à la fin (ou la base si aucun run). */
  finalFiles(): Record<string, string>;
}

/** Délégation frappée par Orqea pour la réparation de CI du dépôt du scénario. */
export function evalDelegation(tools: readonly string[]): Delegation {
  return {
    id: "d-eval-ci",
    agentId: "castor",
    boardIds: [EVAL_BOARD_ID],
    tools: [...tools],
    writesWithoutConfirmation: [castor.CI_FIX_DELEGATED_TOOL],
    repo: EVAL_REPOSITORY,
    branchPattern: castor.CI_FIX_BRANCHES,
  };
}

export function scenarioData(input: ScenarioInput, tools: readonly string[] = []): MockData {
  const delegation = evalDelegation(tools);
  return {
    users: [{ id: "u-eval", name: "Camille", podTokens: [EVAL_POD_TOKEN], sessionTokens: [EVAL_SESSION_TOKEN] }],
    boards: [{ id: EVAL_BOARD_ID, name: "Projet", ownerId: "u-eval", memberIds: [], encrypted: false, repoId: "r-eval" }],
    cards: [card({ ...input.card, id: EVAL_TASK_ID, boardId: EVAL_BOARD_ID })],
    repos: [
      {
        id: "r-eval",
        fullName: EVAL_REPOSITORY,
        defaultBranch: "main",
        githubToken: EVAL_GITHUB_TOKEN,
        head: EVAL_BASE_COMMIT,
        commits: { [EVAL_BASE_COMMIT]: { ...input.repoFiles } },
      },
    ],
    ciRuns: (input.ciRuns ?? []).map((run) => ({ ...run, repoId: "r-eval" })),
    delegations: [
      {
        id: delegation.id,
        userId: "u-eval",
        agentId: "castor",
        token: EVAL_DELEGATION_TOKEN,
        boardIds: [...delegation.boardIds],
        tools: [...delegation.tools],
        writesWithoutConfirmation: [...delegation.writesWithoutConfirmation],
        repo: delegation.repo ?? null,
        branchPattern: delegation.branchPattern ?? null,
        revoked: false,
      },
    ],
  };
}

export function createScenario(input: ScenarioInput): Scenario {
  const agent = defineCastor(castor.loadCastorConfig());
  const mock = new MockOrqea(scenarioData(input, agent.tools));
  const bench = castorBench({
    mock,
    token: input.delegated ? EVAL_DELEGATION_TOKEN : EVAL_POD_TOKEN,
    userId: "u-eval",
    tools: agent.tools,
    ...(input.delegated ? { trigger: "event" as const, delegation: evalDelegation(agent.tools) } : {}),
  });
  return {
    mock,
    bench,
    agent,
    baseFiles: { ...input.repoFiles },
    finalFiles() {
      const run = mock.state.runs.at(-1);
      return run ? { ...run.files } : { ...input.repoFiles };
    },
  };
}

export function userMessageFor(taskId: string = EVAL_TASK_ID): string {
  return `Traitez la carte ${taskId} : faites le changement demandé dans le dépôt lié, puis proposez la pull request.`;
}
