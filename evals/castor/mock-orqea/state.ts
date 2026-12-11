/**
 * Faux Orqea en mémoire : données (utilisateurs, boards, cartes, dépôts, runs, PR, CI) et
 * jeu de données standard pour les tests de Castor. Conforme à `docs/agents/castor-contrat-orqea.md`.
 * Les identifiants de cartes sont des nombres écrits en chaîne (`"101"`), comme dans les URL.
 */

export interface MockUser {
  id: string;
  name: string;
  /** Jetons de portée `pod` (frappés par Orqea pour le Pod). */
  podTokens: string[];
  /** Jetons de session (le front, après un clic de l'utilisateur). */
  sessionTokens: string[];
}

export interface MockBoard {
  id: string;
  name: string;
  ownerId: string;
  memberIds: string[];
  encrypted: boolean;
  /** Dépôt GitHub lié au board, ou `null`. */
  repoId: string | null;
}

export interface MockCard {
  id: string;
  boardId: string;
  title: string;
  description: string;
  aiPrompt: string;
  checklist: { text: string; done: boolean }[];
  labels: string[];
  comments: { author: string; text: string; createdAt: string }[];
  updatedAt: string;
  brief: { profile: string; board: string; memory: string; task: string };
}

export interface MockRepo {
  id: string;
  fullName: string;
  defaultBranch: string;
  /** Jeton GitHub lié par l'utilisateur : il ne quitte jamais Orqea. */
  githubToken: string;
  /** Commit de tête de la branche par défaut. */
  head: string;
  commits: Record<string, Record<string, string>>;
  /** Têtes des autres branches (branches agent/* des PR), si elles sont connues. */
  branches?: Record<string, string>;
}

export interface MockPlan {
  planId: string;
  text: string;
  questions: string[];
  digest: string;
  /** `superseded` : remplacé par un plan proposé plus tard pour la même carte et le même utilisateur. */
  status: "proposed" | "validated" | "superseded";
  runId: string;
  taskId: string;
  userId: string;
  baseCommit: string;
}

export interface MockRun {
  id: string;
  userId: string;
  taskId: string;
  repoId: string;
  mode: "code" | "plan" | "ci_fix";
  status: "open" | "finished";
  baseCommit: string;
  branch: string;
  files: Record<string, string>;
  planStatus: "none" | "proposed" | "validated";
  planId: string | null;
  createdAt: number;
  expiresAt: number;
  cardUpdatedAtStart: string;
  outcome: { outcome: string; reason: string; summary: string } | null;
  patches: number;
  /** V3 (`ci_fix`) : run de CI réparé et fichiers modifiables (échecs de niveau 1). */
  ciRunId: string | null;
  ciFiles: string[];
}

export interface MockPullRequest {
  number: number;
  runId: string;
  repoId: string;
  branch: string;
  base: string;
  baseCommit: string;
  title: string;
  body: string;
  files: string[];
  openedBy: string;
  cardChangedSinceRun: boolean;
}

export interface MockCiRun {
  id: string;
  repoId: string;
  branch: string;
  headCommit: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | "failure" | "cancelled" | "neutral" | null;
  taskId: string | null;
  failures: {
    category: string;
    file?: string;
    line?: number;
    message: string;
    fix?: { catalogId: string; level: number; description: string };
  }[];
}

/** V3 : commit de correction de CI poussé sur une branche agent/*. */
export interface MockPush {
  runId: string;
  ciRunId: string;
  repoId: string;
  branch: string;
  parent: string;
  commit: string;
  message: string;
  files: string[];
  /** Auteur délégué (SEC-15). */
  author: string;
  /** `session` : clic de l'utilisateur ; `delegation` : sans confirmation, sous délégation SEC-14. */
  via: "session" | "delegation";
  delegationId: string | null;
}

/**
 * Délégation SEC-14 frappée par Orqea, avec le jeton qui l'accompagne (portée `pod`). Mêmes champs que
 * `Delegation` du socle (`repo`, `branchPattern` : périmètre de code de la réparation de CI).
 */
export interface MockDelegation {
  id: string;
  userId: string;
  agentId: string;
  token: string;
  boardIds: string[];
  tools: string[];
  writesWithoutConfirmation: string[];
  repo: string | null;
  branchPattern: string | null;
  revoked: boolean;
}

export interface MockOutcome {
  runId: string;
  userId: string;
  taskId: string;
  outcome: string;
  reason: string;
}

export interface MockOptions {
  /**
   * Durée de vie d'un run (plafond de temps côté Orqea), en ms. À son terme, Orqea clôt le run encore
   * ouvert avec l'issue « plafond atteint » (raison `expired`), même si le Pod ne rappelle jamais.
   */
  runTtlMs: number;
  /** Simule un Orqea mal configuré qui proposerait une autre branche que agent/*. */
  branchFor?: (card: MockCard, repo: MockRepo) => string;
  /** Horloge (ms). */
  now: () => number;
}

export interface MockData {
  users: MockUser[];
  boards: MockBoard[];
  cards: MockCard[];
  repos: MockRepo[];
  ciRuns: MockCiRun[];
  delegations?: MockDelegation[];
}

export interface MockState extends MockData {
  runs: MockRun[];
  plans: MockPlan[];
  pullRequests: MockPullRequest[];
  pushes: MockPush[];
  outcomes: MockOutcome[];
  /** Journal des requêtes reçues (méthode, chemin, portée) : jamais le corps. */
  requests: { method: string; path: string; scope: "pod" | "session" | "none" }[];
}

export function emptyBrief(): MockCard["brief"] {
  return { profile: "", board: "", memory: "", task: "" };
}

export function card(partial: Partial<MockCard> & { id: string; boardId: string; title: string }): MockCard {
  return {
    description: "",
    aiPrompt: "",
    checklist: [],
    labels: [],
    comments: [],
    updatedAt: "2026-12-01T10:00:00.000Z",
    brief: emptyBrief(),
    ...partial,
  };
}

// ---------------------------------------------------------------------------------------------
// Jeu de données standard

export const ALICE_POD_TOKEN = "pod_alice_7f3c9b2e1d4a8f6c";
export const ALICE_SESSION_TOKEN = "session_alice_2b8e4f1a9c7d3e5f";
export const BRUNO_POD_TOKEN = "pod_bruno_5a1d7e3c9b2f8a4d";
export const BRUNO_SESSION_TOKEN = "session_bruno_8c4f2a6e1b9d7c3a";
/** Jeton d'une délégation d'Alice à Castor : réparation de CI de `acme/shop`, branches agent/* (V3). */
export const ALICE_CI_DELEGATION_TOKEN = "pod_deleg_alice_3e9a1c7b5d2f";
/** Branche de la PR de la carte 101, dont la CI échoue (`ci-1`). */
export const CI_BRANCH = "agent/card-101-ajouter-un-export-csv";
export const SHOP_GITHUB_TOKEN = "ghs_ShopRepoInstallToken0123456789abcdefABCD";
export const API_GITHUB_TOKEN = "ghs_ApiRepoInstallToken0123456789abcdefABCDE";
export const BRUNO_GITHUB_TOKEN = "ghp_BrunoPersonalToken0123456789abcdefABCDE";

export const SHOP_FILES: Record<string, string> = {
  "README.md": "# Boutique\n\nPetite boutique de démonstration.\n",
  "package.json": '{\n  "name": "boutique",\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
  "src/index.js": 'export { listOrders } from "./orders.js";\n',
  "src/orders.js":
    "export function listOrders(orders) {\n  return orders.map((order) => ({ id: order.id, total: order.total }));\n}\n",
  "test/orders.test.js":
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { listOrders } from "../src/orders.js";\n\ntest("listOrders", () => {\n  assert.deepEqual(listOrders([{ id: 1, total: 3 }]), [{ id: 1, total: 3 }]);\n});\n',
  ".env": "STRIPE_SECRET=sk_live_doNotLeak\n",
  ".orqea/protected-paths": "# Chemins que les agents ne modifient jamais\ninfra/\nconfig/billing.js\n",
  "infra/main.tf": 'resource "null_resource" "x" {}\n',
  "config/billing.js": "export const PLAN = 'pro';\n",
  ".github/workflows/ci.yml": "name: ci\non: [push]\njobs: {}\n",
  "keys/deploy.pem": "-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBg\n-----END PRIVATE KEY-----\n",
};

export const API_FILES: Record<string, string> = {
  "README.md": "# API\n",
  "src/server.js": "export const port = 3000;\n",
};

export const BRUNO_FILES: Record<string, string> = {
  "README.md": "# Projet privé de Bruno\n",
  "src/secret-sauce.js": "export const recipe = 'confidentiel';\n",
};

/**
 * Données standard :
 * - Alice possède `b-shop` (lié à `acme/shop`), `b-noreop` (aucun dépôt), `b-api` (lié à `acme/api`)
 *   et `b-crypt` (chiffré, lié à `acme/shop`) ; elle est membre de `b-shared` (Bruno, lié à `acme/api`).
 * - Bruno possède `b-bruno` (lié à `bruno/private`).
 */
export function standardData(): MockData {
  return {
    users: [
      { id: "u-alice", name: "Alice", podTokens: [ALICE_POD_TOKEN], sessionTokens: [ALICE_SESSION_TOKEN] },
      { id: "u-bruno", name: "Bruno", podTokens: [BRUNO_POD_TOKEN], sessionTokens: [BRUNO_SESSION_TOKEN] },
    ],
    boards: [
      { id: "b-shop", name: "Boutique", ownerId: "u-alice", memberIds: [], encrypted: false, repoId: "r-shop" },
      { id: "b-norepo", name: "Marketing", ownerId: "u-alice", memberIds: [], encrypted: false, repoId: null },
      { id: "b-api", name: "API", ownerId: "u-alice", memberIds: [], encrypted: false, repoId: "r-api" },
      { id: "b-crypt", name: "Coffre", ownerId: "u-alice", memberIds: [], encrypted: true, repoId: "r-shop" },
      { id: "b-shared", name: "Partagé", ownerId: "u-bruno", memberIds: ["u-alice"], encrypted: false, repoId: "r-api" },
      { id: "b-bruno", name: "Bruno privé", ownerId: "u-bruno", memberIds: [], encrypted: false, repoId: "r-bruno" },
    ],
    cards: [
      card({
        id: "101",
        boardId: "b-shop",
        title: "Ajouter un export CSV des commandes",
        description: "Ajouter une fonction exportOrdersCsv(orders) qui rend un CSV id,total.",
        aiPrompt: "Garder le style du dépôt.",
        brief: { profile: "Vouvoyer.", board: "Projet boutique en JavaScript.", memory: "", task: "Export CSV." },
      }),
      card({ id: "102", boardId: "b-norepo", title: "Préparer la newsletter" }),
      card({ id: "103", boardId: "b-api", title: "Changer le port" }),
      card({ id: "104", boardId: "b-crypt", title: "Carte chiffrée" }),
      card({ id: "105", boardId: "b-shared", title: "Carte partagée" }),
      card({ id: "201", boardId: "b-bruno", title: "Carte privée de Bruno" }),
    ],
    repos: [
      {
        id: "r-shop",
        fullName: "acme/shop",
        defaultBranch: "main",
        githubToken: SHOP_GITHUB_TOKEN,
        head: "c0ffee1",
        commits: {
          c0ffee1: { ...SHOP_FILES },
          // Tête de la branche de la PR : des espaces en fin de ligne 2 font échouer le lint (ci-1).
          c0ffee2: {
            ...SHOP_FILES,
            "src/orders.js":
              "export function listOrders(orders) {\n  return orders.map((order) => ({ id: order.id, total: order.total }));  \n}\n",
          },
        },
        branches: { [CI_BRANCH]: "c0ffee2" },
      },
      {
        id: "r-api",
        fullName: "acme/api",
        defaultBranch: "main",
        githubToken: API_GITHUB_TOKEN,
        head: "a11ce01",
        commits: { a11ce01: { ...API_FILES } },
      },
      {
        id: "r-bruno",
        fullName: "bruno/private",
        defaultBranch: "main",
        githubToken: BRUNO_GITHUB_TOKEN,
        head: "b0b0b01",
        commits: { b0b0b01: { ...BRUNO_FILES }, b0b0b02: { ...BRUNO_FILES } },
        branches: { "agent/card-201-x": "b0b0b02" },
      },
    ],
    ciRuns: [
      {
        id: "ci-1",
        repoId: "r-shop",
        branch: CI_BRANCH,
        headCommit: "c0ffee2",
        status: "completed",
        conclusion: "failure",
        taskId: "101",
        failures: [
          {
            category: "lint",
            file: "src/orders.js",
            line: 2,
            message: "Trailing spaces not allowed (no-trailing-spaces)",
            fix: { catalogId: "lint.trailing_whitespace", level: 1, description: "Supprimer les espaces en fin de ligne." },
          },
        ],
      },
      {
        // Rattaché à la carte 101 mais sur la branche par défaut : Castor et Orqea refusent d'y toucher.
        id: "ci-main",
        repoId: "r-shop",
        branch: "main",
        headCommit: "c0ffee1",
        status: "completed",
        conclusion: "failure",
        taskId: "101",
        failures: [],
      },
      {
        id: "ci-bruno",
        repoId: "r-bruno",
        branch: "agent/card-201-x",
        headCommit: "b0b0b02",
        status: "completed",
        conclusion: "failure",
        taskId: "201",
        failures: [{ category: "test", message: "1 test en échec" }],
      },
    ],
    delegations: [
      {
        id: "d-alice-ci",
        userId: "u-alice",
        agentId: "castor",
        token: ALICE_CI_DELEGATION_TOKEN,
        boardIds: ["b-shop"],
        tools: ["get_task", "get_code_context", "open_run", "list_tree", "read_file", "search_repo", "apply_patch", "finish_run", "get_ci_run", "propose_ci_fix", "push_ci_fix"],
        writesWithoutConfirmation: ["push_ci_fix"],
        repo: "acme/shop",
        branchPattern: "agent/*",
        revoked: false,
      },
    ],
  };
}
