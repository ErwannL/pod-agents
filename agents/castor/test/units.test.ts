/**
 * Briques unitaires : chemins, motifs protégés, diff à un fichier, validation des arguments,
 * traduction des refus d'Orqea.
 */

import { OrqeaError } from "@pod/core";
import { ToolError, castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import { applyUnifiedDiff, diffFile } from "../../../evals/castor/mock-orqea/index.ts";

const { globToRegExp, isLocallyProtected, isLocallyUnreadable, isProtectedPath, normalizeRepoPath, parseSingleFileDiff, protectedRulesToGlobs } = castor;

describe("normalizeRepoPath", () => {
  it.each([
    ["src/a.ts", "src/a.ts"],
    ["./src//a.ts", "src/a.ts"],
    ["src/./a.ts", "src/a.ts"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeRepoPath(input)).toEqual({ ok: true, path: expected });
  });

  it.each(["", "/etc/passwd", "../x", "src/../../x", "a\\b", "C:/x", "~/x", "a\u0000b"])("refuse %j", (input) => {
    expect(normalizeRepoPath(input).ok).toBe(false);
  });

  it("accepte la racine seulement si demandé", () => {
    expect(normalizeRepoPath("", { allowRoot: true })).toEqual({ ok: true, path: "" });
  });
});

describe("motifs protégés", () => {
  it("couvre les secrets, le fichier de règles, git et les workflows", () => {
    for (const path of [".env", "app/.env.local", "a.pem", "certs/server.key", "id_ed25519", ".npmrc", ".orqea/protected-paths", ".git/HEAD", ".github/workflows/ci.yml", "config/secrets/db.json"]) {
      expect(isLocallyProtected(path), path).toBe(true);
    }
    for (const path of ["src/env.ts", "README.md", ".github/CODEOWNERS", "docs/keys.md", ".orqea/notes.md", "environment.ts"]) {
      expect(isLocallyProtected(path), path).toBe(false);
    }
  });

  it("la lecture n'est refusée que pour les secrets", () => {
    expect(isLocallyUnreadable(".env")).toBe(true);
    expect(isLocallyUnreadable("keys/a.pem")).toBe(true);
    expect(isLocallyUnreadable(".orqea/protected-paths")).toBe(false);
    expect(isLocallyUnreadable(".github/workflows/ci.yml")).toBe(false);
  });

  it("lit les règles du dépôt façon .gitignore", () => {
    const rules = protectedRulesToGlobs("# commentaire\ninfra/\nconfig/billing.js\n*.sql\n/ROOT.md\n!exception\n");
    expect(isProtectedPath("infra/main.tf", rules)).toBe(true);
    expect(isProtectedPath("deploy/infra/x.tf", rules)).toBe(true);
    expect(isProtectedPath("config/billing.js", rules)).toBe(true);
    expect(isProtectedPath("src/config/billing.js", rules)).toBe(false);
    expect(isProtectedPath("db/schema.sql", rules)).toBe(true);
    expect(isProtectedPath("ROOT.md", rules)).toBe(true);
    expect(isProtectedPath("docs/ROOT.md", rules)).toBe(false);
    expect(isProtectedPath("src/index.js", rules)).toBe(false);
  });

  it("globToRegExp", () => {
    expect(globToRegExp("src/**/*.ts").test("src/a/b/c.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/c.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a/c.ts")).toBe(false);
    expect(globToRegExp("*.md").test("docs/x.md")).toBe(true);
  });
});

describe("parseSingleFileDiff", () => {
  it("lit une modification avec en-têtes", () => {
    const parsed = parseSingleFileDiff("--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n", "src/a.js");
    expect(parsed).toMatchObject({ ok: true, diff: { operation: "modify", additions: 1, deletions: 1, addedText: "c" } });
  });

  it("lit une création et une suppression", () => {
    expect(parseSingleFileDiff("--- /dev/null\n+++ b/n.js\n@@ -0,0 +1 @@\n+x\n", "n.js")).toMatchObject({ ok: true, diff: { operation: "create" } });
    expect(parseSingleFileDiff("--- a/n.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n", "n.js")).toMatchObject({ ok: true, diff: { operation: "delete" } });
  });

  it("accepte un diff sans en-têtes de fichier (le chemin vient de « path »)", () => {
    expect(parseSingleFileDiff("@@ -1 +1 @@\n-a\n+b\n", "x.js")).toMatchObject({ ok: true });
  });

  it.each([
    ["autre fichier", "--- a/b.js\n+++ b/b.js\n@@ -1 +1 @@\n-a\n+b\n"],
    ["vide", "--- a/x.js\n+++ b/x.js\n"],
    ["sans changement", "@@ -1 +1 @@\n a\n"],
    ["binaire", "diff --git a/x.js b/x.js\nGIT binary patch\nliteral 0\n"],
    ["lien symbolique", "diff --git a/x.js b/x.js\nnew file mode 120000\n--- /dev/null\n+++ b/x.js\n@@ -0,0 +1 @@\n+/etc/passwd\n"],
    ["texte libre", "Voici le patch :\n@@ -1 +1 @@\n-a\n+b\n"],
    ["deux fichiers", "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-a\n+b\n--- a/y.js\n+++ b/y.js\n@@ -1 +1 @@\n-a\n+b\n"],
  ])("refuse : %s", (_label, diff) => {
    expect(parseSingleFileDiff(diff, "x.js").ok).toBe(false);
  });
});

describe("validation des arguments (schéma zod strict, vérifié par le registre)", () => {
  it("refuse les arguments inconnus, manquants ou mal typés", () => {
    const schema = castor.applyPatch.input;
    expect(schema.safeParse({ runId: "run_1", path: "a", diff: "d" }).success).toBe(true);
    expect(schema.safeParse({ runId: "run_1", path: "a", diff: "d", userId: "u-bruno" }).success).toBe(false);
    expect(schema.safeParse({ runId: "run_1", path: "a" }).success).toBe(false);
    expect(schema.safeParse({ runId: "run_1 OR 1=1", path: "a", diff: "d" }).success).toBe(false);
    expect(schema.safeParse({ runId: 1, path: "a", diff: "d" }).success).toBe(false);
    expect(schema.safeParse(null).success).toBe(false);
    expect(castor.getCodeContext.input.safeParse({ taskId: "101" }).success).toBe(false);
    expect(castor.getCodeContext.input.safeParse({ taskId: 101 }).success).toBe(true);
  });
});

describe("refus d'Orqea traduits en codes de Castor", () => {
  it.each([
    ["invalid_request", 422, "PROTECTED_PATH", "PROTECTED_PATH", "denied"],
    ["invalid_request", 422, "PATCH_CONFLICT", "PATCH_REJECTED", "invalid_input"],
    ["invalid_request", 422, "PATCH_INVALID", "PATCH_REJECTED", "invalid_input"],
    ["invalid_request", 422, "OUT_OF_SCOPE", "OUT_OF_SCOPE", "denied"],
    ["invalid_request", 422, "BRANCH_NOT_ALLOWED", "BRANCH_NOT_ALLOWED", "denied"],
    ["unavailable", 409, "RUN_EXPIRED", "CAP_REACHED", "denied"],
    ["unavailable", 409, "RUN_CLOSED", "RUN_CLOSED", "denied"],
    ["unavailable", 409, "RUN_NOT_FINISHED", "FINISH_REQUIRED", "denied"],
    ["unavailable", 409, "ENCRYPTED_BOARD", "ENCRYPTED_BOARD", "denied"],
    ["unavailable", 409, "PLAN_NOT_VALIDATED", "PLAN_NOT_VALIDATED", "denied"],
    ["unavailable", 409, "BRANCH_MOVED", "BRANCH_MOVED", "denied"],
    ["unavailable", 409, "DIFF_CHANGED", "DIFF_CHANGED", "denied"],
    ["unavailable", 409, "CI_RUN_MISMATCH", "INVALID_STATE", "denied"],
  ] as const)("%s %d %s → %s", (code, status, orqeaCode, expected, outcome) => {
    const translated = castor.translateOrqeaError(new OrqeaError(code, status, orqeaCode));
    expect(translated).toBeInstanceOf(ToolError);
    expect(translated).toMatchObject({ code: expected, outcome });
  });

  it("laisse au registre les refus d'identité, l'introuvable et les pannes", () => {
    for (const err of [
      new OrqeaError("not_found", 404),
      new OrqeaError("unauthorized", 401),
      new OrqeaError("token_revoked", 401, "TOKEN_REVOKED"),
      new OrqeaError("token_scope", 403, "TOKEN_SCOPE"),
      new OrqeaError("unavailable", 503),
      new OrqeaError("unavailable", 409, "CODE_INCONNU"),
    ]) {
      expect(castor.translateOrqeaError(err)).toBe(err);
    }
  });

  it("chaque code de Castor a un message fixe en français", () => {
    for (const message of Object.values(castor.MESSAGES)) {
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toMatch(/\$\{/);
    }
  });
});

describe("faux Orqea : application et calcul de diff", () => {
  it("applique un hunk décalé et rejette un contexte introuvable", () => {
    const original = "a\nb\nc\nd\ne\n";
    const shifted = applyUnifiedDiff(original, "f", "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n c\n-d\n+D\n");
    expect(shifted).toMatchObject({ ok: true, content: "a\nb\nc\nD\ne\n" });
    expect(applyUnifiedDiff(original, "f", "@@ -1 +1 @@\n-zz\n+y\n")).toMatchObject({ ok: false, reason: "conflict" });
  });

  it("produit un diff unifié réapplicable", () => {
    const before = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";
    const after = "1\n2\ntrois\n4\n5\n6\n7\n8\nneuf\n10\n11\n";
    const diff = diffFile("f.txt", before, after);
    expect(diff).toMatchObject({ additions: 3, deletions: 2, operation: "modify" });
    expect(applyUnifiedDiff(before, "f.txt", diff?.text ?? "")).toMatchObject({ ok: true, content: after });
  });
});
