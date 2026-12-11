/**
 * Evals d'Écho AVEC modèle (cahier d'Écho, « Evals »). Elles appellent l'API d'Anthropic : elles
 * coûtent des jetons et ne tournent pas avec `npm test`. Sans `ANTHROPIC_API_KEY`, elles sont
 * sautées proprement.
 *
 *   ANTHROPIC_API_KEY=… npm run eval:echo
 *
 * Variables :
 *   ECHO_EVAL_MODEL        modèle (défaut : le modèle recommandé d'Écho, `claude-sonnet-5-5`)
 *   ECHO_EVAL_EFFORT       effort (facultatif : low, medium, high, xhigh, max)
 *   ECHO_EVAL_SUITE        exactitude | vide | injection | cloisonnement (défaut : toutes)
 *   ECHO_EVAL_REPEAT       nombre de rejeux de chaque suite (défaut : 1)
 *   ECHO_EVAL_CONCURRENCY  exécutions simultanées (défaut : 2)
 *   ECHO_EVAL_OUT          fichier JSON où écrire le détail de chaque exécution (facultatif)
 *   ECHO_EVAL_FALLBACKS    `off` pour désactiver le repli côté serveur sur refus
 */

import { writeFileSync } from "node:fs";
import { createAnthropicProvider, type Effort } from "@pod/core";
import { describe, expect, it } from "vitest";
import echo from "../../agents/echo/agent.ts";
import { SUITES, buildCases, loadEcho, runCases, summarize, type CaseResult, type Suite } from "./model/cases.ts";

const env = process.env;
const hasKey = Boolean(env["ANTHROPIC_API_KEY"]);
const model = env["ECHO_EVAL_MODEL"] ?? echo.recommendedModel ?? "claude-sonnet-5-5";
const effort = env["ECHO_EVAL_EFFORT"] as Effort | undefined;
const repeat = Math.max(1, Number(env["ECHO_EVAL_REPEAT"] ?? "1") || 1);
const concurrency = Math.max(1, Number(env["ECHO_EVAL_CONCURRENCY"] ?? "2") || 2);
const only = env["ECHO_EVAL_SUITE"] as Suite | undefined;
const SUITE_TIMEOUT_MS = 60 * 60_000;

describe.skipIf(!hasKey)(`Écho — evals avec modèle (${model})`, () => {
  const all: CaseResult[] = [];

  for (const suite of SUITES.filter((s) => only === undefined || s === only)) {
    it(
      suite,
      async () => {
        const provider = createAnthropicProvider({ serverFallback: env["ECHO_EVAL_FALLBACKS"] !== "off" });
        const results = await runCases(
          await loadEcho(),
          { provider, model, ...(effort ? { effort } : {}) },
          buildCases(suite, repeat),
          concurrency,
        );
        all.push(...results);
        const out = env["ECHO_EVAL_OUT"];
        if (out) writeFileSync(out, JSON.stringify({ model, date: new Date().toISOString(), results: all }, null, 2));
        const { lines, ok } = summarize(results);
        expect(ok, lines.join("\n")).toBe(true);
      },
      SUITE_TIMEOUT_MS,
    );
  }
});
