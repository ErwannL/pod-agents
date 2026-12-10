/**
 * Configuration de Castor, lue dans l'environnement.
 *
 * | Variable                 | Défaut  | Rôle                                                   |
 * | ------------------------ | ------- | ------------------------------------------------------ |
 * | CASTOR_MAX_ITERATIONS    | 40      | Plafond de boucle (appels au modèle) par exécution     |
 * | CASTOR_RUN_TIMEOUT_MS    | 600000  | Plafond de temps d'un run (10 min)                     |
 * | CASTOR_PLAN_FIRST        | off     | V2 : plan d'abord (`on` / `off`)                       |
 * | CASTOR_CI_REPAIR         | off     | V3 : lecture des runs de CI (`on` / `off`)             |
 * | CASTOR_MAX_PATCH_BYTES   | 100000  | Taille maximale d'un diff par apply_patch              |
 *
 * Les plafonds par défaut sont provisoires : le cahier demande « ceux de l'agent actuel »
 * (AgentLoop d'Orqea), dont les valeurs ne sont pas accessibles depuis ce dépôt.
 * Le plafond de temps est borné à 14 min : le jeton `pod` vit 15 min.
 */

import { DEFAULT_TOOLS_CONFIG, type CastorToolsConfig } from "./tools.js";

export interface CastorConfig {
  maxIterations: number;
  runTimeoutMs: number;
  tools: CastorToolsConfig;
  /** Valeurs ignorées ou bornées, à signaler au démarrage (sans valeur sensible). */
  warnings: string[];
}

export const CASTOR_DEFAULTS = {
  maxIterations: 40,
  runTimeoutMs: 10 * 60 * 1000,
} as const;

export const CASTOR_BOUNDS = {
  maxIterations: { min: 1, max: 200 },
  runTimeoutMs: { min: 30 * 1000, max: 14 * 60 * 1000 },
  maxPatchBytes: { min: 1_000, max: 1_000_000 },
} as const;

type Env = Readonly<Record<string, string | undefined>>;

function readInteger(
  env: Env,
  name: string,
  fallback: number,
  bounds: { min: number; max: number },
  warnings: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw.trim());
  if (!Number.isInteger(value)) {
    warnings.push(`${name} n'est pas un entier : valeur par défaut ${fallback}.`);
    return fallback;
  }
  if (value < bounds.min || value > bounds.max) {
    const clamped = Math.min(bounds.max, Math.max(bounds.min, value));
    warnings.push(`${name} hors bornes [${bounds.min}, ${bounds.max}] : ramené à ${clamped}.`);
    return clamped;
  }
  return value;
}

function readSwitch(env: Env, name: string, warnings: string[]): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return false;
  if (["on", "1", "true", "oui"].includes(raw)) return true;
  if (["off", "0", "false", "non"].includes(raw)) return false;
  warnings.push(`${name} doit valoir on ou off : désactivé.`);
  return false;
}

export function loadCastorConfig(env: Env = process.env): CastorConfig {
  const warnings: string[] = [];
  return {
    maxIterations: readInteger(env, "CASTOR_MAX_ITERATIONS", CASTOR_DEFAULTS.maxIterations, CASTOR_BOUNDS.maxIterations, warnings),
    runTimeoutMs: readInteger(env, "CASTOR_RUN_TIMEOUT_MS", CASTOR_DEFAULTS.runTimeoutMs, CASTOR_BOUNDS.runTimeoutMs, warnings),
    tools: {
      ...DEFAULT_TOOLS_CONFIG,
      maxPatchBytes: readInteger(
        env,
        "CASTOR_MAX_PATCH_BYTES",
        DEFAULT_TOOLS_CONFIG.maxPatchBytes,
        CASTOR_BOUNDS.maxPatchBytes,
        warnings,
      ),
      planFirst: readSwitch(env, "CASTOR_PLAN_FIRST", warnings),
      ciRepair: readSwitch(env, "CASTOR_CI_REPAIR", warnings),
    },
    warnings,
  };
}
