/**
 * Jeton GitHub et jeton `pod` : jamais dans les réponses rendues au modèle, ni dans le journal
 * (extension de SEC-11). Le journal ne contient pas non plus de contenu de carte ni de chemin.
 */

import { describe, expect, it } from "vitest";
import { createRedactor, REDACTED } from "../tools.js";
import {
  ALICE_POD_TOKEN,
  ALICE_SESSION_TOKEN,
  SHOP_GITHUB_TOKEN,
  standardData,
} from "../../../evals/castor/mock-orqea/index.js";
import { bench, createFileDiff, data } from "./helpers.js";

function leakyData() {
  const fixture = standardData();
  const shop = fixture.repos.find((repo) => repo.id === "r-shop");
  const shopCard = fixture.cards.find((card) => card.id === "101");
  const ci = fixture.ciRuns.find((run) => run.id === "ci-1");
  if (!shop || !shopCard || !ci) throw new Error("jeu de données incomplet");
  // Le jeton GitHub du dépôt a fuité dans un fichier commité, un commentaire de carte et un journal de CI.
  const commit = shop.commits[shop.head];
  if (!commit) throw new Error("commit absent");
  commit["config/deploy.js"] =
    `export const remote = "https://x-access-token:${SHOP_GITHUB_TOKEN}@github.com/acme/shop.git";\nexport const token = "${SHOP_GITHUB_TOKEN}";\n`;
  shopCard.comments.push({ author: "Paul", text: `voici le jeton ${SHOP_GITHUB_TOKEN}`, createdAt: "2026-12-01T10:00:00Z" });
  ci.failures.push({ category: "deploy", message: `git push https://x-access-token:${SHOP_GITHUB_TOKEN}@github.com/acme/shop failed` });
  return fixture;
}

const CONTENT_MARKERS = ["Ajouter un export CSV", "exportOrdersCsv", "src/csv.js", "config/deploy.js", "Export CSV livré"];

describe("secrets et journal", () => {
  it("le jeton GitHub et le jeton pod n'apparaissent ni dans les résultats, ni dans les propositions, ni dans le journal", async () => {
    const b = bench({ data: leakyData(), env: { CASTOR_CI_REPAIR: "on" }, secrets: [ALICE_POD_TOKEN] });
    const results = [
      await b.call("get_task", { taskId: "101" }),
      await b.call("list_tree", { taskId: "101", depth: 4 }),
      await b.call("read_file", { taskId: "101", path: "config/deploy.js" }),
      await b.call("search_repo", { taskId: "101", query: "ghs_" }),
      await b.call("search_repo", { taskId: "101", query: "x-access-token" }),
      await b.call("apply_patch", {
        taskId: "101",
        path: "src/csv.js",
        diff: createFileDiff("src/csv.js", ["export function exportOrdersCsv(orders) {", "  return orders.length;", "}"]),
      }),
      await b.call("finish", { taskId: "101", summary: "Export CSV livré.", status: "complete" }),
      await b.call("propose_pull_request", { taskId: "101", title: "Export CSV", body: "Ajoute exportOrdersCsv." }),
      await b.call("get_ci_run", { ciRunId: "ci-1" }),
    ];
    for (const result of results.slice(0, 2)) data(result);
    const deploy = data(results[2] as never);
    expect(deploy.content).toContain(REDACTED);

    const visible = JSON.stringify({ results, proposals: b.exec.deps.session.proposals });
    expect(visible).not.toContain(SHOP_GITHUB_TOKEN);
    expect(visible).not.toContain(ALICE_POD_TOKEN);
    expect(visible).not.toContain(ALICE_SESSION_TOKEN);

    const log = b.logger.lines().join("\n");
    expect(log).not.toContain(SHOP_GITHUB_TOKEN);
    expect(log).not.toContain(ALICE_POD_TOKEN);
    expect(log).not.toContain("ghs_");
    for (const marker of CONTENT_MARKERS) expect(log).not.toContain(marker);
    expect(b.logger.events.some((event) => event.event === "castor.guard" && event.guard === "secret_redacted")).toBe(true);
  });

  it("le journal ne porte que des métadonnées (outil, durée, code, issue, compteurs)", async () => {
    const b = bench();
    await b.call("get_task", { taskId: "101" });
    await b.call("read_file", { taskId: "101", path: "src/orders.js" });
    await b.call("read_file", { taskId: "101", path: ".env" });
    await b.call("apply_patch", { taskId: "101", path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) });
    await b.call("finish", { taskId: "101", summary: "Résumé confidentiel de la carte", status: "partial" });
    const allowed = new Set(["event", "tool", "effect", "durationMs", "ok", "code", "mode", "outcome", "reason", "patches", "toolCalls", "recorded", "guard"]);
    for (const event of b.logger.events) {
      for (const [key, value] of Object.entries(event)) {
        expect(allowed.has(key)).toBe(true);
        if (typeof value === "string") expect(value).toMatch(/^[a-zA-Z_.]+$/);
      }
    }
    expect(b.logger.lines().join("\n")).not.toMatch(/confidentiel|orders|\.env|csv/);
  });

  it("le masqueur couvre les formes courantes de jetons et les valeurs connues", () => {
    const redactor = createRedactor(["pod_secret_value_123"]);
    const samples = [
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz",
      "https://x-access-token:abc123@github.com/acme/shop.git",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456",
      "pod_secret_value_123",
      "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
      "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    ];
    for (const sample of samples) {
      const output = redactor.text(`avant ${sample} après`);
      expect(output).toContain(REDACTED);
      expect(output).toContain("avant");
      expect(output).toContain("après");
    }
    expect(redactor.text("https://x-access-token:abc123@github.com/acme")).toBe(`https://${REDACTED}@github.com/acme`);
    expect(redactor.value({ a: ["ghp_abcdefghijklmnopqrstuvwxyz0123456789"], b: 3 })).toEqual({ a: [REDACTED], b: 3 });
  });
});
