/**
 * Jeton GitHub, jeton `pod` et session : jamais dans les réponses rendues au modèle, ni dans les
 * propositions, ni dans le journal (extension de SEC-11). Le journal ne contient pas non plus de
 * contenu de carte, de chemin ni de résumé : seulement des métadonnées (logger du socle).
 */

import { ALLOWED_FIELDS } from "@pod/core";
import { castor } from "@pod/tools";
import { describe, expect, it } from "vitest";
import {
  ALICE_CI_DELEGATION_TOKEN,
  ALICE_POD_TOKEN,
  ALICE_SESSION_TOKEN,
  SHOP_GITHUB_TOKEN,
  standardData,
} from "../../../evals/castor/mock-orqea/index.ts";
import { CI1_FIX_DIFF, bench, createFileDiff, data, openRun } from "./helpers.ts";

function leakyData() {
  const fixture = standardData();
  const shop = fixture.repos.find((repo) => repo.id === "r-shop");
  const shopCard = fixture.cards.find((card) => card.id === "101");
  const ci = fixture.ciRuns.find((run) => run.id === "ci-1");
  if (!shop || !shopCard || !ci) throw new Error("jeu de données incomplet");
  // Le jeton GitHub du dépôt a fuité dans un fichier commité, un commentaire de carte, les consignes et un journal de CI.
  for (const commit of Object.values(shop.commits)) {
    commit["config/deploy.js"] =
      `export const remote = "https://x-access-token:${SHOP_GITHUB_TOKEN}@github.com/acme/shop.git";\nexport const token = "${SHOP_GITHUB_TOKEN}";\n`;
  }
  shopCard.comments.push({ author: "Paul", text: `voici le jeton ${SHOP_GITHUB_TOKEN}`, createdAt: "2026-12-01T10:00:00Z" });
  shopCard.brief.memory = `Jeton de déploiement : ${SHOP_GITHUB_TOKEN}`;
  ci.failures.push({ category: "deploy", message: `git push https://x-access-token:${SHOP_GITHUB_TOKEN}@github.com/acme/shop failed` });
  return fixture;
}

const CONTENT_MARKERS = ["Ajouter un export CSV", "exportOrdersCsv", "src/csv.js", "config/deploy.js", "Export CSV livré", "Trailing spaces"];
const TOKENS = [SHOP_GITHUB_TOKEN, ALICE_POD_TOKEN, ALICE_SESSION_TOKEN, ALICE_CI_DELEGATION_TOKEN];

describe("secrets et journal", () => {
  it("le jeton GitHub et le jeton pod n'apparaissent ni dans les résultats, ni dans les propositions, ni dans le journal", async () => {
    const b = bench({ data: leakyData(), env: { CASTOR_CI_REPAIR: "on" } });
    data(await b.call("get_code_context", { taskId: 101 }));
    const runId = await openRun(b, 101);
    data(await b.call("list_tree", { runId, depth: 4 }));
    const deploy = data(await b.call("read_file", { runId, path: "config/deploy.js" }));
    expect(deploy.content).toContain(castor.REDACTED);
    data(await b.call("search_repo", { runId, query: "ghs_" }));
    data(await b.call("search_repo", { runId, query: "x-access-token" }));
    data(
      await b.call("apply_patch", {
        runId,
        path: "src/csv.js",
        diff: createFileDiff("src/csv.js", ["export function exportOrdersCsv(orders) {", "  return orders.length;", "}"]),
      }),
    );
    data(await b.call("finish_run", { runId, summary: "Export CSV livré.", status: "complete" }));
    data(await b.call("propose_pull_request", { runId, title: "Export CSV", body: "Ajoute exportOrdersCsv." }));
    data(await b.call("get_ci_run", { taskId: 101, ciRunId: "ci-1" }));
    const ciRun = await openRun(b, 101, "ci-1");
    data(await b.call("apply_patch", { runId: ciRun, path: "src/orders.js", diff: CI1_FIX_DIFF }));
    data(await b.call("finish_run", { runId: ciRun, summary: "Lint réparé.", status: "complete" }));
    data(await b.call("propose_ci_fix", { runId: ciRun, commitMessage: "fix(lint): espaces en fin de ligne" }));

    // Orqea a bien servi le jeton (fichier, commentaire, journaux de CI) : le Pod l'a masqué.
    expect(JSON.stringify(b.mock.served)).toContain(SHOP_GITHUB_TOKEN);
    const visible = JSON.stringify({ calls: b.toolCalls, proposals: b.proposals });
    for (const token of TOKENS) expect(visible).not.toContain(token);

    const log = b.logger.lines.join("\n");
    for (const token of TOKENS) expect(log).not.toContain(token);
    expect(log).not.toContain("ghs_");
    for (const marker of CONTENT_MARKERS) expect(log).not.toContain(marker);
  });

  it("le journal ne porte que des métadonnées de la liste fermée du socle", async () => {
    const b = bench();
    const runId = await openRun(b, 101);
    await b.call("get_task", { taskId: 101 });
    await b.call("read_file", { runId, path: "src/orders.js" });
    await b.call("read_file", { runId, path: ".env" });
    await b.call("apply_patch", { runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) });
    await b.call("finish_run", { runId, summary: "Résumé confidentiel de la carte", status: "partial" });
    const entries = b.logger.entries();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      for (const key of Object.keys(entry)) expect(["ts", "level", "event", ...ALLOWED_FIELDS]).toContain(key);
    }
    expect(b.logger.lines.join("\n")).not.toMatch(/confidentiel|orders|\.env|csv|STRIPE|sk_live/);
  });

  it("le masqueur couvre les formes courantes de jetons et les valeurs connues", () => {
    const redactor = castor.createRedactor(["pod_secret_value_123"]);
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
      expect(output).toContain(castor.REDACTED);
      expect(output).toContain("avant");
      expect(output).toContain("après");
    }
    expect(redactor.text("https://x-access-token:abc123@github.com/acme")).toBe(`https://${castor.REDACTED}@github.com/acme`);
    expect(redactor.value({ a: ["ghp_abcdefghijklmnopqrstuvwxyz0123456789"], b: 3 })).toEqual({ a: [castor.REDACTED], b: 3 });
  });

  it("un titre, une description, un résumé ou un message de commit qui contient un secret ne sort pas", async () => {
    const b = bench({ env: { CASTOR_CI_REPAIR: "on" } });
    const runId = await openRun(b, 101);
    data(await b.call("apply_patch", { runId, path: "src/csv.js", diff: createFileDiff("src/csv.js", ["x"]) }));
    data(await b.call("finish_run", { runId, summary: `Fait avec ${SHOP_GITHUB_TOKEN}.`, status: "complete" }));
    expect(JSON.stringify(b.mock.state.runs[0]?.outcome)).not.toContain(SHOP_GITHUB_TOKEN);
    expect(await b.call("propose_pull_request", { runId, title: "Export CSV", body: `Jeton ${SHOP_GITHUB_TOKEN}` })).toMatchObject({
      ok: false,
      code: "INVALID_ARGUMENT",
    });
    expect(b.proposals).toHaveLength(0);
  });
});
