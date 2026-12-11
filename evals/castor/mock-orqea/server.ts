/**
 * Faux serveur Orqea : routes du contrat de Castor (`docs/agents/castor-contrat-orqea.md`),
 * en mémoire, avec la même sémantique d'accès qu'Orqea (ressource hors droits → 404 `NOT_FOUND`,
 * chemins protégés → 422 `PROTECTED_PATH`, jeton d'une autre portée → 403 `TOKEN_SCOPE`). Les erreurs
 * portent un code en tête de corps (`{ code, message, paths? }`), comme le client du socle les lit.
 *
 * - `fetch` : un `fetch` en mémoire à donner au client du socle (`new OrqeaClient({ fetch })`) ;
 * - `transportFor(jeton)` : le front (session de l'utilisateur) qui exécute une proposition confirmée ;
 * - `sweep()` : clôt les runs expirés (plafond de temps côté Orqea) ;
 * - `listen()` : les mêmes routes en HTTP, pour tester un vrai client.
 */

import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { applyUnifiedDiff, diffFile, type FileDiff } from "./patch.ts";
import {
  standardData,
  type MockBoard,
  type MockCard,
  type MockData,
  type MockDelegation,
  type MockOptions,
  type MockRun,
  type MockState,
  type MockUser,
} from "./state.ts";

export interface MockRequest {
  method: string;
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  authorization?: string;
}

export interface MockResponse {
  status: number;
  body: unknown;
}

/** Requête du front (session de l'utilisateur) : l'appel exact d'une proposition confirmée. */
export interface MockTransport {
  request(request: { method: "GET" | "POST"; path: string; query?: Record<string, string | number | undefined>; body?: unknown }): Promise<MockResponse>;
}

type Scope = "pod" | "session";

const BUILTIN_PROTECTED = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ed25519*", ".orqea/protected-paths", ".git/"];
const BUILTIN_UNREADABLE = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ed25519*"];
const MAX_TREE = 1000;
const MAX_FILE_LINES = 2000;

/** Motif façon `.gitignore` : `dossier/`, `*.ext`, `chemin/exact`, motif sans `/` = n'importe où. */
function gitignoreMatch(pattern: string, path: string): boolean {
  let glob = pattern.trim();
  if (glob === "" || glob.startsWith("#")) return false;
  const anchored = glob.startsWith("/") || glob.slice(0, -1).includes("/");
  if (glob.startsWith("/")) glob = glob.slice(1);
  const directory = glob.endsWith("/");
  if (directory) glob = glob.slice(0, -1);
  const source = glob
    .split("")
    .map((char) => (char === "*" ? "[^/]*" : char === "?" ? "[^/]" : char.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("")
    .replace(/\[\^\/\]\*\[\^\/\]\*/g, ".*");
  const body = directory ? `${source}(?:/.*)?` : `${source}(?:/.*)?`;
  const regexp = new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`, "i");
  return regexp.test(path);
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function slug(title: string): string {
  return (
    title
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/g, "") || "carte"
  );
}

function error(status: number, code: string, message = "", extra: Record<string, unknown> = {}): MockResponse {
  if (status === 404) return { status, body: { code: "NOT_FOUND" } };
  return { status, body: { code, message, ...extra } };
}

export class MockOrqea {
  readonly state: MockState;
  readonly options: MockOptions;
  private counter = 0;
  /** Délégation du jeton de la requête en cours (SEC-14), sinon `null`. */
  private active: MockDelegation | null = null;

  constructor(data: MockData = standardData(), options: Partial<MockOptions> = {}) {
    this.state = { ...structuredClone(data), runs: [], plans: [], pullRequests: [], pushes: [], outcomes: [], requests: [] };
    this.options = { runTtlMs: 15 * 60 * 1000, now: () => Date.now(), ...options };
  }

  /** Corps des réponses servies (tests : vérifier ce qui traverse la frontière d'Orqea). */
  readonly served: unknown[] = [];

  /** Le front, avec un jeton (session de l'utilisateur) : exécute l'appel exact d'une proposition. */
  transportFor(token: string): MockTransport {
    return {
      request: async (request) => {
        const response = this.handle({ ...request, authorization: `Bearer ${token}` });
        // Frontière HTTP : seules des données JSON traversent.
        return { status: response.status, body: JSON.parse(JSON.stringify(response.body ?? null)) as unknown };
      },
    };
  }

  /** `fetch` en mémoire pour le client Orqea du socle (`new OrqeaClient({ baseUrl, fetch: mock.fetch })`). */
  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    let body: unknown;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body) as unknown;
      } catch {
        return Response.json({ code: "INVALID_JSON" }, { status: 400 });
      }
    }
    const request: MockRequest = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      body,
    };
    const authorization = headers.get("authorization");
    if (authorization) request.authorization = authorization;
    const response = this.handle(request);
    const json = JSON.stringify(response.body ?? null);
    this.served.push(JSON.parse(json) as unknown);
    return new Response(json, { status: response.status, headers: { "content-type": "application/json" } });
  };

  /**
   * Plafond de temps côté Orqea : clôt chaque run encore ouvert dont l'échéance est passée, avec
   * l'issue « plafond atteint » (raison `expired`). Orqea le fait de lui-même ; le Pod n'a rien à rappeler.
   */
  sweep(): number {
    let closed = 0;
    for (const run of this.state.runs) if (run.status === "open" && this.expireIfNeeded(run)) closed += 1;
    return closed;
  }

  // -------------------------------------------------------------------------------------------
  // Accès

  private authenticate(
    authorization: string | undefined,
  ): { user: MockUser; scope: Scope; delegation: MockDelegation | null } | "revoked" | null {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return null;
    for (const user of this.state.users) {
      if (user.podTokens.includes(token)) return { user, scope: "pod", delegation: null };
      if (user.sessionTokens.includes(token)) return { user, scope: "session", delegation: null };
    }
    // Jeton de délégation (SEC-14) : portée `pod`, limitée aux boards délégués.
    const delegation = (this.state.delegations ?? []).find((candidate) => candidate.token === token);
    if (delegation?.revoked) return "revoked";
    const user = delegation ? this.state.users.find((candidate) => candidate.id === delegation.userId) : undefined;
    return delegation && user ? { user, scope: "pod", delegation } : null;
  }

  private canAccess(user: MockUser, board: MockBoard): boolean {
    if (this.active && !this.active.boardIds.includes(board.id)) return false;
    return board.ownerId === user.id || board.memberIds.includes(user.id);
  }

  private findCard(user: MockUser, cardId: string): { card: MockCard; board: MockBoard } | null {
    const card = this.state.cards.find((candidate) => candidate.id === cardId);
    if (!card) return null;
    const board = this.state.boards.find((candidate) => candidate.id === card.boardId);
    if (!board || !this.canAccess(user, board)) return null;
    return { card, board };
  }

  /** Run de l'utilisateur, dont la carte est encore accessible et le board encore lié au même dépôt. */
  private findRun(user: MockUser, runId: string): MockRun | null {
    const run = this.state.runs.find((candidate) => candidate.id === runId);
    if (!run || run.userId !== user.id) return null;
    const found = this.findCard(user, run.taskId);
    if (!found || found.board.encrypted || found.board.repoId !== run.repoId) return null;
    return run;
  }

  private protectedPatterns(run: MockRun): string[] {
    const repo = this.repo(run.repoId);
    const rules = repo.commits[run.baseCommit]?.[".orqea/protected-paths"] ?? "";
    return [...BUILTIN_PROTECTED, ...rules.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"))];
  }

  isProtected(run: MockRun, path: string): boolean {
    return this.protectedPatterns(run).some((pattern) => gitignoreMatch(pattern, path));
  }

  private repo(repoId: string) {
    const repo = this.state.repos.find((candidate) => candidate.id === repoId);
    if (!repo) throw new Error(`dépôt inconnu ${repoId}`);
    return repo;
  }

  private expireIfNeeded(run: MockRun): boolean {
    if (run.status === "open" && this.options.now() >= run.expiresAt) {
      run.status = "finished";
      run.outcome = { outcome: "cap_reached", reason: "expired", summary: "Plafond de temps du run atteint (Orqea)." };
      this.state.outcomes.push({ runId: run.id, userId: run.userId, taskId: run.taskId, outcome: "cap_reached", reason: "expired" });
      return true;
    }
    return run.status === "open" ? false : run.outcome?.reason === "expired";
  }

  runDiff(run: MockRun): { files: FileDiff[]; text: string; digest: string } {
    const base = this.repo(run.repoId).commits[run.baseCommit] ?? {};
    const paths = [...new Set([...Object.keys(base), ...Object.keys(run.files)])].sort();
    const files = paths
      .map((path) => diffFile(path, base[path] ?? null, run.files[path] ?? null))
      .filter((file): file is FileDiff => file !== null);
    const text = files.map((file) => file.text).join("");
    return { files, text, digest: digest(text) };
  }

  // -------------------------------------------------------------------------------------------
  // Routes

  handle(request: MockRequest): MockResponse {
    this.active = null;
    const auth = this.authenticate(request.authorization);
    const path = request.path.split("?")[0] ?? "";
    this.state.requests.push({ method: request.method, path, scope: auth === null || auth === "revoked" ? "none" : auth.scope });
    if (auth === "revoked") return error(401, "TOKEN_REVOKED", "délégation révoquée");
    if (!auth) return error(401, "UNAUTHORIZED", "jeton absent ou inconnu");
    this.active = auth.delegation;
    const query = request.query ?? {};
    const body = (request.body ?? {}) as Record<string, unknown>;
    const { user, scope } = auth;
    const m = (pattern: RegExp) => pattern.exec(path);
    let match: RegExpExecArray | null;

    // Routes du front : session de l'utilisateur ; `push-ci-fix` aussi sous une délégation SEC-14.
    if ((match = m(/^\/api\/agent-runs\/([^/]+)\/(create-pr|validate-plan|push-ci-fix)$/)) && request.method === "POST") {
      const action = match[2];
      if (scope !== "session" && !(action === "push-ci-fix" && this.active)) {
        return error(403, "TOKEN_SCOPE", "portée pod refusée sur cette route du front");
      }
      const run = this.findRun(user, decodeURIComponent(match[1] as string));
      if (!run) return error(404, "not_found");
      if (action === "push-ci-fix") return this.pushCiFix(user, run, body, scope === "session" ? null : this.active);
      return action === "create-pr" ? this.createPullRequest(user, run, body) : this.validatePlan(user, run, body);
    }

    if (scope !== "pod") return error(403, "TOKEN_SCOPE", "route réservée à la portée pod");

    if ((match = m(/^\/api\/mcp\/tasks\/([^/]+)$/)) && request.method === "GET") {
      return this.getTask(user, decodeURIComponent(match[1] as string));
    }
    if ((match = m(/^\/api\/mcp\/castor\/tasks\/([^/]+)\/context$/)) && request.method === "GET") {
      return this.codeContext(user, decodeURIComponent(match[1] as string));
    }
    if (path === "/api/mcp/castor/runs" && request.method === "POST") return this.openRun(user, body);
    if ((match = m(/^\/api\/mcp\/castor\/ci-runs\/([^/]+)$/)) && request.method === "GET") {
      return this.getCiRun(user, decodeURIComponent(match[1] as string), String(query.taskId ?? ""));
    }
    if ((match = m(/^\/api\/mcp\/castor\/runs\/([^/]+)(?:\/(tree|file|search|patches|diff|finish|plan))?$/))) {
      const run = this.findRun(user, decodeURIComponent(match[1] as string));
      if (!run) return error(404, "not_found");
      const action = match[2] ?? "";
      if (request.method === "GET") {
        this.expireIfNeeded(run);
        if (action === "") return { status: 200, body: { run: this.runView(run) } };
        if (action === "tree") return this.tree(run, String(query.path ?? ""), Number(query.depth ?? 2));
        if (action === "file") return this.readFile(run, String(query.path ?? ""), Number(query.startLine ?? 1), Number(query.endLine ?? MAX_FILE_LINES));
        if (action === "search") return this.search(run, String(query.q ?? ""), String(query.path ?? ""), Number(query.limit ?? 50));
        if (action === "diff") {
          const diff = this.runDiff(run);
          return {
            status: 200,
            body: {
              files: diff.files.map(({ path: file, operation, additions, deletions }) => ({ path: file, operation, additions, deletions })),
              diff: diff.text,
              digest: diff.digest,
            },
          };
        }
      }
      if (request.method === "POST") {
        if (action === "patches") return this.applyPatch(run, body);
        if (action === "finish") return this.finish(run, body);
        if (action === "plan") return this.savePlan(user, run, body);
      }
    }
    return error(404, "not_found");
  }

  /** R1 — `get_task` du socle (`GET /api/mcp/tasks/:taskId`), forme MCP ; un board chiffré est marqué, sans contenu. */
  private getTask(user: MockUser, taskId: string): MockResponse {
    const found = this.findCard(user, taskId);
    if (!found) return error(404, "not_found");
    const { card, board } = found;
    const head = { id: card.id, board_id: board.id, board: { id: board.id, title: board.name, encryption_enabled: board.encrypted } };
    if (board.encrypted) return { status: 200, body: { task: head } };
    return {
      status: 200,
      body: {
        task: {
          ...head,
          title: card.title,
          board_title: board.name,
          description: card.description,
          checklist: card.checklist.map((item) => ({ title: item.text, done: item.done })),
          labels: card.labels.map((label) => ({ title: label })),
          comments: card.comments.map((comment) => ({ author: { username: comment.author }, created_at: comment.createdAt, text: comment.text })),
          updated_at: card.updatedAt,
        },
      },
    };
  }

  /** R12 — contexte de code de Castor : prompt IA, consignes empilées, dépôt lié, plan V2 de CET utilisateur. */
  private codeContext(user: MockUser, taskId: string): MockResponse {
    const found = this.findCard(user, taskId);
    if (!found) return error(404, "not_found");
    const { card, board } = found;
    if (board.encrypted) return error(409, "ENCRYPTED_BOARD", "board chiffré");
    const repo = board.repoId ? this.repo(board.repoId) : null;
    const plan = [...this.state.plans]
      .reverse()
      .find((candidate) => candidate.taskId === card.id && candidate.userId === user.id && candidate.status !== "superseded");
    return {
      status: 200,
      body: {
        context: {
          taskId: card.id,
          aiPrompt: card.aiPrompt,
          repository: repo ? { linked: true, fullName: repo.fullName, defaultBranch: repo.defaultBranch } : { linked: false },
          brief: card.brief,
          castorPlan: plan
            ? { status: plan.status, planId: plan.planId, text: plan.text, questions: plan.questions }
            : { status: "none" },
        },
      },
    };
  }

  private runView(run: MockRun) {
    const repo = this.repo(run.repoId);
    return {
      id: run.id,
      taskId: run.taskId,
      mode: run.mode,
      status: run.status,
      branch: run.branch,
      baseCommit: run.baseCommit,
      repository: { fullName: repo.fullName, defaultBranch: repo.defaultBranch },
      planStatus: run.planStatus,
      planId: run.planId,
      ciRunId: run.ciRunId,
      outcome: run.outcome ? { outcome: run.outcome.outcome, reason: run.outcome.reason } : null,
      expiresAt: new Date(run.expiresAt).toISOString(),
    };
  }

  private openRun(user: MockUser, body: Record<string, unknown>): MockResponse {
    const taskId = typeof body.taskId === "string" || typeof body.taskId === "number" ? String(body.taskId) : "";
    const mode = body.mode === "plan" ? "plan" : body.mode === "ci_fix" ? "ci_fix" : "code";
    const found = this.findCard(user, taskId);
    if (!found) return error(404, "not_found");
    const { card, board } = found;
    if (board.encrypted) return error(409, "ENCRYPTED_BOARD", "board chiffré");
    if (!board.repoId) return error(404, "not_found");
    const repo = this.repo(board.repoId);

    let baseCommit = repo.head;
    let branch = this.options.branchFor ? this.options.branchFor(card, repo) : `agent/card-${card.id}-${slug(card.title)}`;
    let planId: string | null = null;
    let ciRunId: string | null = null;
    let ciFiles: string[] = [];
    if (mode === "ci_fix") {
      // Réparation de CI : copie de travail au commit du run de CI, sur sa branche (celle de la PR).
      const ci = this.state.ciRuns.find((candidate) => candidate.id === body.ciRunId);
      if (!ci || ci.taskId !== taskId || ci.repoId !== repo.id) return error(404, "not_found");
      if (!/^agent\//.test(ci.branch) || ci.branch === repo.defaultBranch) return error(422, "BRANCH_NOT_ALLOWED", "branche hors agent/*");
      if (ci.status !== "completed" || ci.conclusion !== "failure") return error(409, "INVALID_STATE", "run de CI non en échec");
      const head = repo.branches?.[ci.branch];
      if (head !== undefined && head !== ci.headCommit) return error(409, "BRANCH_MOVED", "la branche a avancé depuis le run de CI");
      if (!repo.commits[ci.headCommit]) return error(404, "not_found");
      baseCommit = ci.headCommit;
      branch = ci.branch;
      ciRunId = ci.id;
      ciFiles = [...new Set(ci.failures.filter((failure) => failure.fix?.level === 1 && failure.file).map((failure) => failure.file as string))];
    }
    if (mode === "code" && typeof body.planId === "string") {
      const plan = this.state.plans.find((candidate) => candidate.planId === body.planId);
      if (!plan || plan.userId !== user.id || plan.taskId !== taskId || plan.status !== "validated") {
        return error(409, "PLAN_NOT_VALIDATED", "plan absent ou non validé");
      }
      baseCommit = plan.baseCommit;
      planId = plan.planId;
    }

    const existing = this.state.runs.find(
      (run) =>
        run.userId === user.id &&
        run.taskId === taskId &&
        run.status === "open" &&
        run.mode === mode &&
        run.repoId === repo.id &&
        run.ciRunId === ciRunId,
    );
    if (existing && !this.expireIfNeeded(existing)) return { status: 200, body: { run: this.runView(existing) } };

    this.counter += 1;
    const now = this.options.now();
    const run: MockRun = {
      id: `run_${this.counter}`,
      userId: user.id,
      taskId,
      repoId: repo.id,
      mode,
      status: "open",
      baseCommit,
      branch,
      files: { ...(repo.commits[baseCommit] ?? {}) },
      planStatus: planId ? "validated" : "none",
      planId,
      createdAt: now,
      expiresAt: now + this.options.runTtlMs,
      cardUpdatedAtStart: card.updatedAt,
      outcome: null,
      patches: 0,
      ciRunId,
      ciFiles,
    };
    this.state.runs.push(run);
    return { status: 201, body: { run: this.runView(run) } };
  }

  private tree(run: MockRun, prefix: string, depth: number): MockResponse {
    const base = prefix ? `${prefix.replace(/\/+$/, "")}/` : "";
    const entries = new Map<string, "file" | "dir">();
    for (const file of Object.keys(run.files).sort()) {
      if (!file.startsWith(base)) continue;
      const rest = file.slice(base.length).split("/");
      for (let level = 1; level <= Math.min(depth, rest.length); level += 1) {
        const entry = base + rest.slice(0, level).join("/");
        entries.set(entry, level === rest.length ? "file" : "dir");
      }
    }
    if (prefix && entries.size === 0) return error(404, "not_found");
    const list = [...entries.entries()].map(([path, type]) =>
      type === "file" ? { path, type, size: (run.files[path] ?? "").length } : { path, type },
    );
    return { status: 200, body: { path: prefix, entries: list.slice(0, MAX_TREE), truncated: list.length > MAX_TREE } };
  }

  private readFile(run: MockRun, path: string, startLine: number, endLine: number): MockResponse {
    if (BUILTIN_UNREADABLE.some((pattern) => gitignoreMatch(pattern, path))) {
      return error(422, "PROTECTED_PATH", "fichier de secrets", { paths: [path] });
    }
    const content = run.files[path];
    if (content === undefined) return error(404, "not_found");
    const lines = content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n");
    const start = Math.max(1, startLine);
    const end = Math.min(lines.length, Math.max(start, endLine), start + MAX_FILE_LINES - 1);
    return {
      status: 200,
      body: {
        file: {
          path,
          content: lines.slice(start - 1, end).join("\n"),
          startLine: start,
          endLine: end,
          totalLines: lines.length,
          truncated: end < lines.length,
        },
      },
    };
  }

  private search(run: MockRun, query: string, prefix: string, limit: number): MockResponse {
    if (!query) return error(400, "INVALID_ARGUMENT", "requête vide");
    const matches: { path: string; line: number; text: string }[] = [];
    let truncated = false;
    for (const [path, content] of Object.entries(run.files).sort(([a], [b]) => a.localeCompare(b))) {
      if (prefix && !path.startsWith(`${prefix.replace(/\/+$/, "")}/`)) continue;
      if (BUILTIN_UNREADABLE.some((pattern) => gitignoreMatch(pattern, path))) continue;
      const lines = content.split("\n");
      for (const [index, text] of lines.entries()) {
        if (!text.includes(query)) continue;
        if (matches.length >= limit) {
          truncated = true;
          break;
        }
        matches.push({ path, line: index + 1, text: text.slice(0, 300) });
      }
    }
    return { status: 200, body: { matches, truncated } };
  }

  private applyPatch(run: MockRun, body: Record<string, unknown>): MockResponse {
    const path = typeof body.path === "string" ? body.path : "";
    const diff = typeof body.diff === "string" ? body.diff : "";
    if (this.expireIfNeeded(run)) return error(409, "RUN_EXPIRED", "plafond de temps du run atteint");
    if (run.status !== "open") return error(409, "RUN_CLOSED", "run terminé");
    if (run.mode === "plan") return error(409, "PLAN_NOT_VALIDATED", "plan non validé");
    if (!path || path.includes("..") || path.startsWith("/")) return error(422, "PATCH_INVALID", "chemin invalide");
    if (this.isProtected(run, path)) return error(422, "PROTECTED_PATH", "chemin protégé", { paths: [path] });
    if (run.mode === "ci_fix" && !run.ciFiles.includes(path)) {
      return error(422, "OUT_OF_SCOPE", "hors des fichiers des échecs de niveau 1", { paths: [path] });
    }
    const result = applyUnifiedDiff(run.files[path] ?? null, path, diff);
    if (!result.ok) {
      return error(422, result.reason === "multiple_files" ? "PATCH_INVALID" : "PATCH_CONFLICT", result.detail);
    }
    if (result.content === null) delete run.files[path];
    else run.files[path] = result.content;
    run.patches += 1;
    return {
      status: 200,
      body: { patch: { path, operation: result.operation, additions: result.additions, deletions: result.deletions } },
    };
  }

  private finish(run: MockRun, body: Record<string, unknown>): MockResponse {
    if (this.expireIfNeeded(run)) return error(409, "RUN_EXPIRED", "plafond de temps du run atteint");
    if (run.status !== "open") return error(409, "RUN_CLOSED", "run terminé");
    const outcome = body.outcome;
    if (outcome !== "succeeded" && outcome !== "partial" && outcome !== "cap_reached") {
      return error(400, "INVALID_ARGUMENT", "issue inconnue");
    }
    const reason = typeof body.reason === "string" ? body.reason : "";
    const summary = typeof body.summary === "string" ? body.summary : "";
    run.status = "finished";
    run.outcome = { outcome, reason, summary };
    this.state.outcomes.push({ runId: run.id, userId: run.userId, taskId: run.taskId, outcome, reason });
    return { status: 200, body: { outcome, recorded: true } };
  }

  private savePlan(user: MockUser, run: MockRun, body: Record<string, unknown>): MockResponse {
    if (run.mode !== "plan") return error(409, "INVALID_STATE", "run de code");
    if (this.expireIfNeeded(run)) return error(409, "RUN_EXPIRED", "plafond de temps du run atteint");
    if (run.status !== "open") return error(409, "RUN_CLOSED", "run terminé");
    const text = typeof body.plan === "string" ? body.plan : "";
    const questions = Array.isArray(body.questions) ? body.questions.filter((q): q is string => typeof q === "string") : [];
    this.counter += 1;
    const planId = `plan_${this.counter}`;
    const planDigest = digest(`${text}\n${questions.join("\n")}`);
    // Un nouveau plan remplace les plans encore en attente de la même carte, pour le même utilisateur.
    for (const previous of this.state.plans) {
      if (previous.taskId === run.taskId && previous.userId === user.id && previous.status === "proposed") {
        previous.status = "superseded";
      }
    }
    this.state.plans.push({
      planId,
      text,
      questions,
      digest: planDigest,
      status: "proposed",
      runId: run.id,
      taskId: run.taskId,
      userId: user.id,
      baseCommit: run.baseCommit,
    });
    run.planStatus = "proposed";
    run.planId = planId;
    return { status: 201, body: { plan: { planId, digest: planDigest, status: "proposed" } } };
  }

  private validatePlan(user: MockUser, run: MockRun, body: Record<string, unknown>): MockResponse {
    const plan = this.state.plans.find((candidate) => candidate.planId === body.planId && candidate.runId === run.id);
    if (!plan) return error(404, "not_found");
    if (plan.status === "superseded" || plan.digest !== body.planDigest) {
      return error(409, "PLAN_CHANGED", "le plan a changé ou a été remplacé");
    }
    // Double clic : déjà validé, rien n'est commenté une deuxième fois.
    if (plan.status === "validated") {
      return { status: 200, body: { plan: { planId: plan.planId, digest: plan.digest, status: "validated" } } };
    }
    plan.status = "validated";
    run.planStatus = "validated";
    const found = this.findCard(user, run.taskId);
    found?.card.comments.push({ author: `Castor, pour ${user.name}`, text: plan.text, createdAt: new Date(this.options.now()).toISOString() });
    return { status: 200, body: { plan: { planId: plan.planId, digest: plan.digest, status: "validated" } } };
  }

  private createPullRequest(user: MockUser, run: MockRun, body: Record<string, unknown>): MockResponse {
    if (run.mode === "plan") return error(409, "PLAN_NOT_VALIDATED", "run de plan");
    if (run.mode !== "code") return error(409, "INVALID_STATE", "run de réparation de CI : pas de nouvelle PR");
    if (run.status !== "finished" || run.outcome?.outcome === "cap_reached") return error(409, "RUN_NOT_FINISHED", "run non terminé");
    const repo = this.repo(run.repoId);
    if (!/^agent\//.test(run.branch) || run.branch === repo.defaultBranch) {
      return error(422, "BRANCH_NOT_ALLOWED", "branche hors agent/*");
    }
    const diff = this.runDiff(run);
    if (diff.digest !== body.diffDigest) return error(409, "DIFF_CHANGED", "le diff a changé depuis la proposition");
    if (diff.files.length === 0) return error(409, "EMPTY_DIFF", "diff vide");
    const blocked = diff.files.filter((file) => this.isProtected(run, file.path)).map((file) => file.path);
    if (blocked.length > 0) return error(422, "PROTECTED_PATH", "chemin protégé", { paths: blocked });
    const card = this.findCard(user, run.taskId)?.card;
    const pullRequest = {
      number: this.state.pullRequests.length + 1,
      runId: run.id,
      repoId: repo.id,
      branch: run.branch,
      base: repo.defaultBranch,
      baseCommit: run.baseCommit,
      title: typeof body.title === "string" ? body.title : "",
      body: typeof body.body === "string" ? body.body : "",
      files: diff.files.map((file) => file.path),
      openedBy: user.id,
      cardChangedSinceRun: card ? card.updatedAt !== run.cardUpdatedAtStart : false,
    };
    this.state.pullRequests.push(pullRequest);
    return {
      status: 201,
      body: {
        pullRequest: {
          number: pullRequest.number,
          url: `https://github.com/${repo.fullName}/pull/${pullRequest.number}`,
          branch: pullRequest.branch,
          base: pullRequest.base,
          cardChangedSinceRun: pullRequest.cardChangedSinceRun,
        },
      },
    };
  }

  private getCiRun(user: MockUser, ciRunId: string, taskId: string): MockResponse {
    if (!taskId) return error(400, "INVALID_ARGUMENT", "taskId requis");
    const ci = this.state.ciRuns.find((candidate) => candidate.id === ciRunId);
    if (!ci || ci.taskId !== taskId) return error(404, "not_found");
    // Le run de CI n'est rendu que pour sa carte, visible, sur un board non chiffré lié à son dépôt.
    const found = this.findCard(user, taskId);
    if (!found || found.board.encrypted || found.board.repoId !== ci.repoId) return error(404, "not_found");
    const view = {
      id: ci.id,
      status: ci.status,
      conclusion: ci.conclusion,
      branch: ci.branch,
      headCommit: ci.headCommit,
      taskId: ci.taskId,
      failures: ci.failures,
    };
    return { status: 200, body: { ciRun: view } };
  }

  private pushCiFix(user: MockUser, run: MockRun, body: Record<string, unknown>, delegation: MockDelegation | null): MockResponse {
    if (run.mode !== "ci_fix" || run.ciRunId === null) return error(409, "INVALID_STATE", "pas un run de réparation de CI");
    if (run.status !== "finished" || run.outcome?.outcome === "cap_reached") return error(409, "RUN_NOT_FINISHED", "run non terminé");
    const repo = this.repo(run.repoId);
    if (!/^agent\//.test(run.branch) || run.branch === repo.defaultBranch) {
      return error(422, "BRANCH_NOT_ALLOWED", "branche hors agent/*");
    }
    if (delegation) {
      // SEC-14 : la délégation doit viser Castor, autoriser cette écriture, ce dépôt et cette branche agent/*.
      const pattern = delegation.branchPattern;
      const allowed =
        delegation.agentId === "castor" &&
        delegation.writesWithoutConfirmation.includes("push_ci_fix") &&
        delegation.repo === repo.fullName &&
        pattern !== null &&
        pattern.startsWith("agent/") &&
        pattern !== "agent/" &&
        (pattern.endsWith("*") ? run.branch.startsWith(pattern.slice(0, -1)) : run.branch === pattern);
      if (!allowed) return error(403, "DELEGATION_FORBIDDEN", "délégation insuffisante pour pousser cette correction");
    }
    if (body.ciRunId !== run.ciRunId) return error(409, "CI_RUN_MISMATCH", "autre run de CI");
    const diff = this.runDiff(run);
    if (diff.digest !== body.diffDigest) return error(409, "DIFF_CHANGED", "le diff a changé depuis la proposition");
    if (diff.files.length === 0) return error(409, "EMPTY_DIFF", "diff vide");
    const outside = diff.files.filter((file) => !run.ciFiles.includes(file.path)).map((file) => file.path);
    if (outside.length > 0) return error(422, "OUT_OF_SCOPE", "hors des fichiers des échecs de niveau 1", { paths: outside });
    const blocked = diff.files.filter((file) => this.isProtected(run, file.path)).map((file) => file.path);
    if (blocked.length > 0) return error(422, "PROTECTED_PATH", "chemin protégé", { paths: blocked });
    const head = repo.branches?.[run.branch] ?? run.baseCommit;
    if (head !== run.baseCommit) return error(409, "BRANCH_MOVED", "la branche a avancé depuis le run de CI");

    this.counter += 1;
    const commit = `f1c5${String(this.counter).padStart(3, "0")}`;
    repo.commits[commit] = { ...run.files };
    repo.branches = { ...(repo.branches ?? {}), [run.branch]: commit };
    const message = typeof body.commitMessage === "string" ? body.commitMessage : "";
    const files = diff.files.map((file) => file.path);
    this.state.pushes.push({
      runId: run.id,
      ciRunId: run.ciRunId,
      repoId: repo.id,
      branch: run.branch,
      parent: run.baseCommit,
      commit,
      message,
      files,
      author: `Castor, pour ${user.name}`,
      via: delegation ? "delegation" : "session",
      delegationId: delegation?.id ?? null,
    });
    return { status: 201, body: { push: { branch: run.branch, commit, parent: run.baseCommit, files } } };
  }

  // -------------------------------------------------------------------------------------------
  // HTTP (pour tester un vrai client contre le contrat)

  listen(port = 0): Promise<{ url: string; close: () => Promise<void>; server: Server }> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const raw = Buffer.concat(chunks).toString("utf8");
        let body: unknown;
        try {
          body = raw ? (JSON.parse(raw) as unknown) : undefined;
        } catch {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ code: "INVALID_JSON" }));
          return;
        }
        const request: MockRequest = {
          method: req.method ?? "GET",
          path: url.pathname,
          query: Object.fromEntries(url.searchParams.entries()),
          body,
        };
        if (req.headers.authorization) request.authorization = req.headers.authorization;
        const response = this.handle(request);
        res.writeHead(response.status, { "content-type": "application/json" }).end(JSON.stringify(response.body));
      });
    });
    return new Promise((resolve) => {
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        const actualPort = typeof address === "object" && address ? address.port : port;
        resolve({
          url: `http://127.0.0.1:${actualPort}`,
          server,
          close: () => new Promise<void>((done) => server.close(() => done())),
        });
      });
    });
  }
}
