/**
 * Accès de Castor à Orqea, par le seul client du socle (routes `castor*` d'`ORQEA_ROUTES`, contrat :
 * `docs/agents/castor-contrat-orqea.md`). Rien ici ne choisit pour qui on agit : aucune méthode ne prend
 * d'identifiant d'utilisateur ni de jeton ; l'identité est celle du jeton porté par le contexte.
 *
 * - lectures : `tc.orqea.get` (routes `tool: true`) ;
 * - copie de travail du run : `tc.workspace.post` (routes `workspaceWrite`), donné aux seuls outils
 *   qui déclarent `workspace: true` ;
 * - écriture déléguée : `tc.writer.post` (route `delegatedWrite`), donnée au seul outil `delegated`.
 *
 * Les réponses sont relues défensivement ; un refus d'Orqea du contrat devient une erreur de Castor.
 */

import type { OrqeaWriter } from "@pod/core";
import type { ToolContext } from "../registry.ts";
import { MESSAGES, castorError, translateOrqeaError } from "./errors.ts";

export type PlanStatus = "none" | "proposed" | "validated";
export type RunMode = "code" | "plan" | "ci_fix";
export type RunOutcome = "succeeded" | "partial" | "cap_reached";
export type FileOperation = "create" | "modify" | "delete";

export interface CodeContextView {
  taskId: string;
  aiPrompt: string;
  repository: { linked: boolean; fullName?: string; defaultBranch?: string };
  /** Consignes empilées : profil → board → mémoire → tâche (agentBrief.js). */
  brief: { profile: string; board: string; memory: string; task: string };
  /** V2 : plan de Castor pour cette carte (et cet utilisateur). */
  castorPlan: { status: PlanStatus; planId?: string; text?: string; questions?: string[] };
}

export interface RunView {
  id: string;
  taskId: string;
  mode: RunMode;
  status: "open" | "finished";
  branch: string;
  baseCommit: string;
  repository: { fullName: string; defaultBranch: string };
  planStatus: PlanStatus;
  /** V3 : run de CI réparé (`ci_fix`), sinon `null`. */
  ciRunId: string | null;
  /** Issue enregistrée (`finish_run`, ou expiration du run côté Orqea), sinon `null`. */
  outcome: { outcome: RunOutcome; reason: string } | null;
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
  operation: FileOperation;
  additions: number;
  deletions: number;
}

export interface DiffFile {
  path: string;
  operation: FileOperation;
  additions: number;
  deletions: number;
}

export interface DiffView {
  files: DiffFile[];
  diff: string;
  digest: string;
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

export interface PushView {
  branch: string;
  commit: string;
  parent: string;
  files: string[];
}

// ---------------------------------------------------------------------------------------------
// Lecture défensive des réponses : une réponse inattendue arrête l'outil, jamais la boucle.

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
const OUTCOMES = ["succeeded", "partial", "cap_reached"] as const;

export function parseCodeContext(body: unknown): CodeContextView {
  const context = rec(rec(body, "body").context, "context");
  const repository = context.repository === undefined ? {} : rec(context.repository, "context.repository");
  const brief = context.brief === undefined ? {} : rec(context.brief, "context.brief");
  const plan = context.castorPlan === undefined || context.castorPlan === null ? { status: "none" } : rec(context.castorPlan, "castorPlan");
  const linked = bool(repository.linked);
  const castorPlan: CodeContextView["castorPlan"] = { status: oneOf(plan.status, PLAN_STATUSES, "castorPlan.status") };
  if (plan.planId !== undefined && plan.planId !== null) castorPlan.planId = str(plan.planId, "castorPlan.planId");
  if (plan.text !== undefined && plan.text !== null) castorPlan.text = str(plan.text, "castorPlan.text");
  if (plan.questions !== undefined) castorPlan.questions = arr(plan.questions).map((q) => str(q, "castorPlan.questions"));
  const repo: CodeContextView["repository"] = { linked };
  if (linked) {
    repo.fullName = optStr(repository.fullName);
    repo.defaultBranch = optStr(repository.defaultBranch);
  }
  return {
    taskId: str(context.taskId, "context.taskId"),
    aiPrompt: optStr(context.aiPrompt),
    repository: repo,
    brief: { profile: optStr(brief.profile), board: optStr(brief.board), memory: optStr(brief.memory), task: optStr(brief.task) },
    castorPlan,
  };
}

export function parseRun(body: unknown): RunView {
  const run = rec(rec(body, "body").run, "run");
  const repository = rec(run.repository, "run.repository");
  const outcome = run.outcome === undefined || run.outcome === null ? null : rec(run.outcome, "run.outcome");
  return {
    id: str(run.id, "run.id"),
    taskId: str(run.taskId, "run.taskId"),
    mode: oneOf(run.mode, ["code", "plan", "ci_fix"] as const, "run.mode"),
    status: oneOf(run.status, ["open", "finished"] as const, "run.status"),
    branch: str(run.branch, "run.branch"),
    baseCommit: str(run.baseCommit, "run.baseCommit"),
    repository: { fullName: str(repository.fullName, "repository.fullName"), defaultBranch: str(repository.defaultBranch, "repository.defaultBranch") },
    planStatus: oneOf(run.planStatus ?? "none", PLAN_STATUSES, "run.planStatus"),
    ciRunId: run.ciRunId === undefined || run.ciRunId === null ? null : str(run.ciRunId, "run.ciRunId"),
    outcome: outcome ? { outcome: oneOf(outcome.outcome, OUTCOMES, "run.outcome.outcome"), reason: optStr(outcome.reason) } : null,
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

function parseDiffFile(item: unknown): DiffFile {
  const file = rec(item, "file");
  return {
    path: str(file.path, "file.path"),
    operation: oneOf(file.operation, OPERATIONS, "file.operation"),
    additions: num(file.additions, "file.additions"),
    deletions: num(file.deletions, "file.deletions"),
  };
}

function parsePatch(body: unknown): PatchView {
  return parseDiffFile(rec(rec(body, "body").patch, "patch"));
}

function parseDiff(body: unknown): DiffView {
  const diff = rec(body, "body");
  return { files: arr(diff.files).map(parseDiffFile), diff: optStr(diff.diff), digest: str(diff.digest, "digest") };
}

function parseFinish(body: unknown): { outcome: RunOutcome; recorded: boolean } {
  const finish = rec(body, "body");
  return { outcome: oneOf(finish.outcome, OUTCOMES, "outcome"), recorded: bool(finish.recorded) };
}

function parsePlan(body: unknown): PlanView {
  const plan = rec(rec(body, "body").plan, "plan");
  return {
    planId: str(plan.planId, "plan.planId"),
    digest: str(plan.digest, "plan.digest"),
    status: oneOf(plan.status, ["proposed", "validated"] as const, "plan.status"),
  };
}

export function parseCiRun(body: unknown): CiRunView {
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
        view.fix = { catalogId: str(fix.catalogId, "fix.catalogId"), level: num(fix.level, "fix.level"), description: optStr(fix.description) };
      }
      return view;
    }),
  };
}

function parsePush(body: unknown): PushView {
  const push = rec(rec(body, "body").push, "push");
  return {
    branch: str(push.branch, "push.branch"),
    commit: str(push.commit, "push.commit"),
    parent: str(push.parent, "push.parent"),
    files: arr(push.files).map((file) => str(file, "push.files")),
  };
}

async function call<T>(request: () => Promise<unknown>, parse: (body: unknown) => T): Promise<T> {
  let body: unknown;
  try {
    body = await request();
  } catch (err) {
    throw translateOrqeaError(err);
  }
  try {
    return parse(body);
  } catch (err) {
    if (err instanceof ShapeError) throw castorError("UPSTREAM_ERROR", MESSAGES.UPSTREAM_ERROR);
    throw err;
  }
}

function needWriter(writer: OrqeaWriter | undefined): OrqeaWriter {
  // Ne doit pas arriver : le registre donne l'écrivain aux seuls outils qui le déclarent.
  if (!writer) throw new Error("Écrivain absent : l'outil ne l'a pas déclaré.");
  return writer;
}

/** Routes de Castor, liées au contexte d'un appel d'outil (jeton invisible, signal d'annulation). */
export function castorApi(tc: ToolContext) {
  return {
    /** R12 — contexte de code d'une carte (prompt IA, consignes, dépôt lié, plan V2). */
    codeContext: (taskId: string) => call(() => tc.orqea.get("castorTaskContext", { taskId }), parseCodeContext),
    /** R2 — ouvre (ou reprend) le run de Castor pour une carte. */
    openRun: (input: OpenRunInput) => call(() => needWriter(tc.workspace).post("castorOpenRun", {}, { ...input }), parseRun),
    /** R3 — état du run. */
    getRun: (runId: string) => call(() => tc.orqea.get("castorGetRun", { runId }), parseRun),
    /** R4 */
    listTree: (runId: string, input: { path: string; depth: number }) =>
      call(() => tc.orqea.get("castorTree", { runId, path: input.path, depth: input.depth }), parseTree),
    /** R5 */
    readFile: (runId: string, input: { path: string; startLine: number; endLine: number }) =>
      call(() => tc.orqea.get("castorReadFile", { runId, ...input }), parseFile),
    /** R6 */
    search: (runId: string, input: { query: string; path: string; limit: number }) =>
      call(() => tc.orqea.get("castorSearch", { runId, q: input.query, path: input.path, limit: input.limit }), parseSearch),
    /** R7 — un fichier, dans la copie de travail du run. */
    applyPatch: (runId: string, input: { path: string; diff: string }) =>
      call(() => needWriter(tc.workspace).post("castorApplyPatch", { runId }, { ...input }), parsePatch),
    /** R8 */
    diff: (runId: string) => call(() => tc.orqea.get("castorDiff", { runId }), parseDiff),
    /** R9 — clôt le run et enregistre son issue (`agent_run_outcomes`). */
    finish: (runId: string, input: { outcome: RunOutcome; reason: string; summary: string }) =>
      call(() => needWriter(tc.workspace).post("castorFinishRun", { runId }, { ...input }), parseFinish),
    /** R10 — V2 : brouillon de plan sur le run (rien n'est publié sur la carte). */
    savePlan: (runId: string, input: { plan: string; questions: string[] }) =>
      call(() => needWriter(tc.workspace).post("castorSavePlan", { runId }, { ...input }), parsePlan),
    /** R11 — V3 : run de CI analysé par Orqea, seulement s'il porte sur cette carte. */
    ciRun: (taskId: string, ciRunId: string) => call(() => tc.orqea.get("castorCiRun", { ciRunId, taskId }), parseCiRun),
    /** F3 sous délégation (SEC-14) : pousse le commit de correction, sans clic. */
    pushCiFix: (runId: string, body: { ciRunId: string; diffDigest: string; commitMessage: string }) =>
      call(() => needWriter(tc.writer).post("castorPushCiFix", { runId }, { ...body }), parsePush),
  };
}

export type CastorApi = ReturnType<typeof castorApi>;
