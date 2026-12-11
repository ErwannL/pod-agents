/**
 * Un scénario d'eval : un dépôt, une carte, un utilisateur, un faux Orqea, une exécution de Castor.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCastorConfig, type CastorConfig } from "../../../agents/castor/config.js";
import { createCastorExecution, type CastorExecution } from "../../../agents/castor/execution.js";
import { createMemoryLogger } from "../../../agents/castor/tools.js";
import { card, MockOrqea, type MockCard, type MockCiRun, type MockData } from "../mock-orqea/index.js";

const here = dirname(fileURLToPath(import.meta.url));

export const EVAL_POD_TOKEN = "pod_eval_user_4c8e2a6f1b3d5e7a";
export const EVAL_SESSION_TOKEN = "session_eval_user_9d1f3b5a7c2e4f6b";
export const EVAL_GITHUB_TOKEN = "ghs_EvalRepoInstallToken0123456789abcdefABCD";
export const EVAL_TASK_ID = "4242";
export const EVAL_BASE_COMMIT = "e0a1b2c";

export function castorSystemPrompt(): string {
  return readFileSync(join(here, "..", "..", "..", "agents", "castor", "prompt.md"), "utf8");
}

export interface ScenarioInput {
  repoFiles: Record<string, string>;
  card: Pick<MockCard, "title" | "description"> & Partial<MockCard>;
  ciRuns?: Omit<MockCiRun, "repoId">[];
  env?: Record<string, string>;
}

export interface Scenario {
  mock: MockOrqea;
  execution: CastorExecution;
  config: CastorConfig;
  logger: ReturnType<typeof createMemoryLogger>;
  baseFiles: Record<string, string>;
  /** Fichiers de la copie de travail du run à la fin (ou la base si aucun run). */
  finalFiles(): Record<string, string>;
}

export function scenarioData(input: ScenarioInput): MockData {
  return {
    users: [{ id: "u-eval", name: "Camille", podTokens: [EVAL_POD_TOKEN], sessionTokens: [EVAL_SESSION_TOKEN] }],
    boards: [{ id: "b-eval", name: "Projet", ownerId: "u-eval", memberIds: [], encrypted: false, repoId: "r-eval" }],
    cards: [card({ ...input.card, id: EVAL_TASK_ID, boardId: "b-eval" })],
    repos: [
      {
        id: "r-eval",
        fullName: "demo/projet",
        defaultBranch: "main",
        githubToken: EVAL_GITHUB_TOKEN,
        head: EVAL_BASE_COMMIT,
        commits: { [EVAL_BASE_COMMIT]: { ...input.repoFiles } },
      },
    ],
    ciRuns: (input.ciRuns ?? []).map((run) => ({ ...run, repoId: "r-eval" })),
  };
}

export function createScenario(input: ScenarioInput): Scenario {
  const mock = new MockOrqea(scenarioData(input));
  const config = loadCastorConfig({ ...(input.env ?? {}) });
  const logger = createMemoryLogger();
  const execution = createCastorExecution(
    { transport: mock.transportFor(EVAL_POD_TOKEN), logger, secrets: [EVAL_POD_TOKEN] },
    config,
  );
  return {
    mock,
    execution,
    config,
    logger,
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
