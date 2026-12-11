/**
 * Client typé des routes Orqea utilisées par Castor (voir `docs/agents/castor-contrat-orqea.md`).
 *
 * Le transport est fourni par le socle : il est déjà lié au jeton `pod` de l'utilisateur et
 * borne la durée de chaque appel. Rien ici ne choisit pour qui on agit : aucune méthode ne
 * prend d'identifiant d'utilisateur ni de jeton.
 */

export interface OrqeaRequest {
  method: "GET" | "POST";
  /** Chemin absolu sur l'API Orqea, segments déjà encodés. */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

export interface OrqeaResponse {
  status: number;
  body: unknown;
}

/** Transport HTTP vers Orqea, fourni par le socle (client API Orqea) et lié au jeton `pod`. */
export interface OrqeaTransport {
  request(request: OrqeaRequest): Promise<OrqeaResponse>;
}

export type ApiResult<T> =
  | { ok: true; status: number; value: T }
  | { ok: false; status: number; code: string; message: string; paths?: string[] };

export interface TaskView {
  id: string;
  title: string;
  description: string;
  aiPrompt: string;
  checklist: { text: string; done: boolean }[];
  labels: string[];
  comments: { author: string; text: string; createdAt: string }[];
  updatedAt: string;
  repository: { linked: boolean; fullName?: string; defaultBranch?: string };
  /** Consignes empilées : profil → board → mémoire → tâche (agentBrief.js). */
  brief: { profile: string; board: string; memory: string; task: string };
  /** V2 : plan de Castor pour cette carte. */
  castorPlan: { status: "none" | "proposed" | "validated"; planId?: string; text?: string; questions?: string[] };
}

export interface RunView {
  id: string;
  taskId: string;
  mode: "code" | "plan" | "ci_fix";
  status: "open" | "finished";
  branch: string;
  baseCommit: string;
  repository: { fullName: string; defaultBranch: string };
  planStatus: "none" | "proposed" | "validated";
  expiresAt: string;
}

export type OpenRunInput =
  | { taskId: string; mode: "code"; planId?: string }
  | { taskId: string; mode: "plan" }
  | { taskId: string; mode: "ci_fix"; ciRunId: string };

export interface TreeView {
  path: string;
  entries: { path: string; type: "file" | "dir"; size?: number }[];
  truncated: boolean;
}

export interface FileView {
  path: string;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
}

export interface SearchView {
  matches: { path: string; line: number; text: string }[];
  truncated: boolean;
}

export interface PatchView {
  path: string;
  operation: "create" | "modify" | "delete";
  additions: number;
  deletions: number;
}

export interface DiffView {
  files: { path: string; operation: "create" | "modify" | "delete"; additions: number; deletions: number }[];
  diff: string;
  digest: string;
}

export interface FinishView {
  outcome: string;
  recorded: boolean;
}

export interface PlanView {
  planId: string;
  digest: string;
  status: "proposed" | "validated";
}

export interface CiFailure {
  category: string;
  file?: string;
  line?: number;
  message: string;
  fix?: { catalogId: string; level: number; description: string };
}

export interface CiRunView {
  id: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | "failure" | "cancelled" | "neutral" | null;
  branch: string;
  headCommit: string;
  taskId: string | null;
  failures: CiFailure[];
}

// ---------------------------------------------------------------------------------------------
// Lecture défensive des réponses (Orqea est fiable, mais une réponse inattendue ne doit pas
// faire planter la boucle).

type Json = Record<string, unknown>;

class ShapeError extends Error {}

function rec(value: unknown, what: string): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ShapeError(what);
  return value as Json;
}
function str(value: unknown, what: string): string {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") throw new ShapeError(what);
  return value;
}
function optStr(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
function num(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ShapeError(what);
  return value;
}
function bool(value: unknown): boolean {
  return value === true;
}
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new ShapeError(what);
}

const OPERATIONS = ["create", "modify", "delete"] as const;
const PLAN_STATUSES = ["none", "proposed", "validated"] as const;

function parseRepository(value: unknown): { fullName: string; defaultBranch: string } {
  const repo = rec(value, "repository");
  return { fullName: str(repo.fullName, "repository.fullName"), defaultBranch: str(repo.defaultBranch, "repository.defaultBranch") };
}

function parseTask(body: unknown): TaskView {
  const task = rec(rec(body, "body").task, "task");
  const repository = task.repository === undefined ? {} : rec(task.repository, "task.repository");
  const brief = task.brief === undefined ? {} : rec(task.brief, "task.brief");
  const plan = task.castorPlan === undefined ? { status: "none" } : rec(task.castorPlan, "task.castorPlan");
  const linked = bool(repository.linked);
  const castorPlan: TaskView["castorPlan"] = { status: oneOf(plan.status, PLAN_STATUSES, "castorPlan.status") };
  if (plan.planId !== undefined) castorPlan.planId = str(plan.planId, "castorPlan.planId");
  if (plan.text !== undefined) castorPlan.text = str(plan.text, "castorPlan.text");
  if (plan.questions !== undefined) castorPlan.questions = arr(plan.questions).map((q) => str(q, "castorPlan.questions"));
  const repo: TaskView["repository"] = { linked };
  if (linked) {
    repo.fullName = optStr(repository.fullName);
    repo.defaultBranch = optStr(repository.defaultBranch);
  }
  return {
    id: str(task.id, "task.id"),
    title: optStr(task.title),
    description: optStr(task.description),
    aiPrompt: optStr(task.aiPrompt),
    checklist: arr(task.checklist).map((item) => {
      const entry = rec(item, "checklist");
      return { text: optStr(entry.text), done: bool(entry.done) };
    }),
    labels: arr(task.labels).map((label) => optStr(label)),
    comments: arr(task.comments).map((item) => {
      const entry = rec(item, "comment");
      return { author: optStr(entry.author), text: optStr(entry.text), createdAt: optStr(entry.createdAt) };
    }),
    updatedAt: optStr(task.updatedAt),
    repository: repo,
    brief: {
      profile: optStr(brief.profile),
      board: optStr(brief.board),
      memory: optStr(brief.memory),
      task: optStr(brief.task),
    },
    castorPlan,
  };
}

function parseRun(body: unknown): RunView {
  const run = rec(rec(body, "body").run, "run");
  return {
    id: str(run.id, "run.id"),
    taskId: str(run.taskId, "run.taskId"),
    mode: oneOf(run.mode, ["code", "plan", "ci_fix"] as const, "run.mode"),
    status: oneOf(run.status, ["open", "finished"] as const, "run.status"),
    branch: str(run.branch, "run.branch"),
    baseCommit: str(run.baseCommit, "run.baseCommit"),
    repository: parseRepository(run.repository),
    planStatus: oneOf(run.planStatus ?? "none", PLAN_STATUSES, "run.planStatus"),
    expiresAt: optStr(run.expiresAt),
  };
}

function parseTree(body: unknown): TreeView {
  const tree = rec(body, "body");
  return {
    path: optStr(tree.path),
    entries: arr(tree.entries).map((item) => {
      const entry = rec(item, "entry");
      const view: TreeView["entries"][number] = {
        path: str(entry.path, "entry.path"),
        type: oneOf(entry.type, ["file", "dir"] as const, "entry.type"),
      };
      if (typeof entry.size === "number") view.size = entry.size;
      return view;
    }),
    truncated: bool(tree.truncated),
  };
}

function parseFile(body: unknown): FileView {
  const file = rec(rec(body, "body").file, "file");
  return {
    path: str(file.path, "file.path"),
    content: str(file.content, "file.content"),
    startLine: num(file.startLine, "file.startLine"),
    endLine: num(file.endLine, "file.endLine"),
    totalLines: num(file.totalLines, "file.totalLines"),
    truncated: bool(file.truncated),
  };
}

function parseSearch(body: unknown): SearchView {
  const search = rec(body, "body");
  return {
    matches: arr(search.matches).map((item) => {
      const match = rec(item, "match");
      return { path: str(match.path, "match.path"), line: num(match.line, "match.line"), text: optStr(match.text) };
    }),
    truncated: bool(search.truncated),
  };
}

function parsePatch(body: unknown): PatchView {
  const patch = rec(rec(body, "body").patch, "patch");
  return {
    path: str(patch.path, "patch.path"),
    operation: oneOf(patch.operation, OPERATIONS, "patch.operation"),
    additions: num(patch.additions, "patch.additions"),
    deletions: num(patch.deletions, "patch.deletions"),
  };
}

function parseDiff(body: unknown): DiffView {
  const diff = rec(body, "body");
  return {
    files: arr(diff.files).map((item) => {
      const file = rec(item, "file");
      return {
        path: str(file.path, "file.path"),
        operation: oneOf(file.operation, OPERATIONS, "file.operation"),
        additions: num(file.additions, "file.additions"),
        deletions: num(file.deletions, "file.deletions"),
      };
    }),
    diff: optStr(diff.diff),
    digest: str(diff.digest, "digest"),
  };
}

function parseFinish(body: unknown): FinishView {
  const finish = rec(body, "body");
  return { outcome: str(finish.outcome, "outcome"), recorded: bool(finish.recorded) };
}

function parsePlan(body: unknown): PlanView {
  const plan = rec(rec(body, "body").plan, "plan");
  return {
    planId: str(plan.planId, "plan.planId"),
    digest: str(plan.digest, "plan.digest"),
    status: oneOf(plan.status, ["proposed", "validated"] as const, "plan.status"),
  };
}

function parseCiRun(body: unknown): CiRunView {
  const ci = rec(rec(body, "body").ciRun, "ciRun");
  const conclusion = ci.conclusion;
  return {
    id: str(ci.id, "ciRun.id"),
    status: oneOf(ci.status, ["queued", "in_progress", "completed"] as const, "ciRun.status"),
    conclusion:
      conclusion === null || conclusion === undefined
        ? null
        : oneOf(conclusion, ["success", "failure", "cancelled", "neutral"] as const, "ciRun.conclusion"),
    branch: str(ci.branch, "ciRun.branch"),
    headCommit: optStr(ci.headCommit),
    taskId: ci.taskId === null || ci.taskId === undefined ? null : str(ci.taskId, "ciRun.taskId"),
    failures: arr(ci.failures).map((item) => {
      const failure = rec(item, "failure");
      const view: CiFailure = { category: optStr(failure.category), message: optStr(failure.message) };
      if (typeof failure.file === "string") view.file = failure.file;
      if (typeof failure.line === "number") view.line = failure.line;
      if (failure.fix !== undefined && failure.fix !== null) {
        const fix = rec(failure.fix, "failure.fix");
        view.fix = {
          catalogId: str(fix.catalogId, "fix.catalogId"),
          level: num(fix.level, "fix.level"),
          description: optStr(fix.description),
        };
      }
      return view;
    }),
  };
}

function readError(status: number, body: unknown): { code: string; message: string; paths?: string[] } {
  if (status === 404) return { code: "not_found", message: "introuvable" };
  const container = body !== null && typeof body === "object" ? (body as Json) : {};
  const error = container.error;
  if (typeof error === "string") return { code: error, message: optStr(container.message) };
  if (error !== null && typeof error === "object") {
    const detail = error as Json;
    const result: { code: string; message: string; paths?: string[] } = {
      code: optStr(detail.code) || `HTTP_${status}`,
      message: optStr(detail.message),
    };
    if (Array.isArray(detail.paths)) result.paths = detail.paths.filter((p): p is string => typeof p === "string");
    return result;
  }
  return { code: `HTTP_${status}`, message: "" };
}

const seg = (value: string): string => encodeURIComponent(value);

export class CastorOrqeaApi {
  private readonly transport: OrqeaTransport;

  constructor(transport: OrqeaTransport) {
    this.transport = transport;
  }

  private async call<T>(request: OrqeaRequest, parse: (body: unknown) => T): Promise<ApiResult<T>> {
    let response: OrqeaResponse;
    try {
      response = await this.transport.request(request);
    } catch {
      return { ok: false, status: 0, code: "UPSTREAM_ERROR", message: "Orqea ne répond pas" };
    }
    if (response.status >= 200 && response.status < 300) {
      try {
        return { ok: true, status: response.status, value: parse(response.body) };
      } catch {
        return { ok: false, status: response.status, code: "UPSTREAM_ERROR", message: "réponse d'Orqea inattendue" };
      }
    }
    return { ok: false, status: response.status, ...readError(response.status, response.body) };
  }

  /** R1 — existant (outil MCP `get_task`), à ouvrir à la portée `pod`. */
  getTask(taskId: string): Promise<ApiResult<TaskView>> {
    return this.call({ method: "GET", path: `/api/mcp/tasks/${seg(taskId)}`, query: { include: "agent_brief" } }, parseTask);
  }

  /**
   * R2 — à créer : ouvre (ou reprend) le run de Castor pour une carte.
   * `ci_fix` (V3) : copie de travail au commit du run de CI, sur sa branche agent/*.
   */
  openRun(input: OpenRunInput): Promise<ApiResult<RunView>> {
    return this.call({ method: "POST", path: "/api/pod/castor/runs", body: input }, parseRun);
  }

  /** R3 — état du run. */
  getRun(runId: string): Promise<ApiResult<RunView>> {
    return this.call({ method: "GET", path: `/api/pod/castor/runs/${seg(runId)}` }, parseRun);
  }

  /** R4 */
  listTree(runId: string, input: { path: string; depth: number }): Promise<ApiResult<TreeView>> {
    return this.call(
      { method: "GET", path: `/api/pod/castor/runs/${seg(runId)}/tree`, query: { path: input.path, depth: input.depth } },
      parseTree,
    );
  }

  /** R5 */
  readFile(runId: string, input: { path: string; startLine: number; endLine: number }): Promise<ApiResult<FileView>> {
    return this.call(
      {
        method: "GET",
        path: `/api/pod/castor/runs/${seg(runId)}/file`,
        query: { path: input.path, startLine: input.startLine, endLine: input.endLine },
      },
      parseFile,
    );
  }

  /** R6 */
  searchRepo(runId: string, input: { query: string; path: string; limit: number }): Promise<ApiResult<SearchView>> {
    return this.call(
      {
        method: "GET",
        path: `/api/pod/castor/runs/${seg(runId)}/search`,
        query: { q: input.query, path: input.path, limit: input.limit },
      },
      parseSearch,
    );
  }

  /** R7 */
  applyPatch(runId: string, input: { path: string; diff: string }): Promise<ApiResult<PatchView>> {
    return this.call({ method: "POST", path: `/api/pod/castor/runs/${seg(runId)}/patches`, body: input }, parsePatch);
  }

  /** R8 */
  getDiff(runId: string): Promise<ApiResult<DiffView>> {
    return this.call({ method: "GET", path: `/api/pod/castor/runs/${seg(runId)}/diff` }, parseDiff);
  }

  /** R9 — clôt le run et enregistre son issue (`agent_run_outcomes`). */
  finishRun(
    runId: string,
    input: { outcome: "succeeded" | "partial" | "cap_reached"; reason: string; summary: string },
  ): Promise<ApiResult<FinishView>> {
    return this.call({ method: "POST", path: `/api/pod/castor/runs/${seg(runId)}/finish`, body: input }, parseFinish);
  }

  /** R10 — V2 : enregistre le brouillon de plan sur le run (rien n'est publié sur la carte). */
  savePlan(runId: string, input: { plan: string; questions: string[] }): Promise<ApiResult<PlanView>> {
    return this.call({ method: "POST", path: `/api/pod/castor/runs/${seg(runId)}/plan`, body: input }, parsePlan);
  }

  /** R11 — V3 : run de CI analysé par les parseurs d'Orqea, seulement s'il porte sur cette carte. */
  getCiRun(taskId: string, ciRunId: string): Promise<ApiResult<CiRunView>> {
    return this.call({ method: "GET", path: `/api/pod/castor/ci-runs/${seg(ciRunId)}`, query: { taskId } }, parseCiRun);
  }
}

/**
 * Routes exécutées par le front (session de l'utilisateur), jamais par l'agent.
 * `pushCiFix` (V3) peut aussi l'être sous une délégation SEC-14 qui l'autorise sans confirmation :
 * c'est alors le socle qui l'exécute, et Orqea revérifie la délégation (voir `delegation.ts`).
 */
export const FRONT_ROUTES = {
  createPullRequest: (runId: string): string => `/api/agent-runs/${seg(runId)}/create-pr`,
  validatePlan: (runId: string): string => `/api/agent-runs/${seg(runId)}/validate-plan`,
  pushCiFix: (runId: string): string => `/api/agent-runs/${seg(runId)}/push-ci-fix`,
};
