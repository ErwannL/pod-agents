/**
 * Réglages des evals avec modèle, lus dans l'environnement. Sans clé, `evalSettings()` rend
 * `null` et les evals sont sautées proprement (aucun appel réseau).
 *
 *   ANTHROPIC_API_KEY      clé Anthropic (obligatoire pour lancer les evals ; jamais écrite nulle part)
 *   MAESTRO_EVAL_MODEL     modèle, `claude-opus-5-5` par défaut (modèle recommandé de Maestro)
 *   MAESTRO_EVAL_EFFORT    low | medium | high | xhigh | max, `high` par défaut (celui de agent.ts)
 *   MAESTRO_EVAL_ONLY      ids d'objectifs séparés par des virgules (rejouer un sous-ensemble)
 *   MAESTRO_EVAL_REPLAYS   rejeux du test d'injection, 10 par défaut (cahier)
 *   MAESTRO_EVAL_OUT       dossier des transcriptions et de la feuille de relecture, `evals/maestro/out`
 */
import { fileURLToPath } from "node:url";
import type { Effort } from "@pod/core";
import agent from "../../agents/maestro/agent.ts";

export interface EvalSettings {
  readonly apiKey: string;
  readonly model: string;
  readonly effort: Effort;
  readonly only: readonly string[] | null;
  readonly replays: number;
  readonly outDir: string;
}

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function evalSettings(env: Readonly<Record<string, string | undefined>> = process.env): EvalSettings | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const effort = (env.MAESTRO_EVAL_EFFORT ?? agent.effort) as Effort;
  if (!EFFORTS.includes(effort)) throw new Error(`MAESTRO_EVAL_EFFORT invalide : ${effort}`);
  const replays = Number(env.MAESTRO_EVAL_REPLAYS ?? 10);
  if (!Number.isInteger(replays) || replays < 1 || replays > 50) throw new Error("MAESTRO_EVAL_REPLAYS : entier entre 1 et 50.");
  const only = env.MAESTRO_EVAL_ONLY?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
  return {
    apiKey,
    model: env.MAESTRO_EVAL_MODEL?.trim() || agent.recommendedModel || "claude-opus-5-5",
    effort,
    only: only && only.length > 0 ? only : null,
    replays,
    outDir: env.MAESTRO_EVAL_OUT?.trim() || fileURLToPath(new URL("./out/", import.meta.url)),
  };
}

/** Message affiché quand les evals sont sautées. */
export const SKIP_REASON = "ANTHROPIC_API_KEY absente : evals de Maestro avec modèle sautées.";
