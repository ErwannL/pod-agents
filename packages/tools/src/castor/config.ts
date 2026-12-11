/**
 * Configuration de Castor, lue dans l'environnement.
 *
 * | Variable                 | Défaut  | Rôle                                                        |
 * | ------------------------ | ------- | ----------------------------------------------------------- |
 * | CASTOR_MAX_ITERATIONS    | 40      | Tours du modèle par exécution (1 à 50, plafond du socle)    |
 * | CASTOR_RUN_TIMEOUT_MS    | 600000  | Durée d'une exécution (30 s à 14 min ; le jeton vit 15 min) |
 * | CASTOR_MAX_TOTAL_TOKENS  | 800000  | Jetons d'une exécution (au plus 1 000 000, plafond du socle) |
 * | CASTOR_PLAN_FIRST        | off     | V2 : plan d'abord (`on` / `off`)                            |
 * | CASTOR_CI_REPAIR         | off     | V3 : réparation de CI, déclencheur `event` (`on` / `off`)   |
 * | CASTOR_MAX_PATCH_BYTES   | 100000  | Taille maximale d'un diff par `apply_patch`                 |
 *
 * L'agent (`agents/castor/agent.ts`) lit la configuration à son chargement ; les outils la relisent
 * à chaque appel (`castorToolSettings`), ce qui suffit puisque l'environnement ne change pas en cours
 * de route. Aucune valeur n'est un secret.
 */

export interface CastorConfig {
  maxIterations: number;
  runTimeoutMs: number;
  maxTotalTokens: number;
  planFirst: boolean;
  ciRepair: boolean;
  maxPatchBytes: number;
  /** Valeurs ignorées ou bornées, à signaler (sans valeur sensible). */
  warnings: string[];
}

export const CASTOR_DEFAULTS = {
  maxIterations: 40,
  runTimeoutMs: 10 * 60_000,
  maxTotalTokens: 800_000,
  maxPatchBytes: 100_000,
} as const;

export const CASTOR_BOUNDS = {
  maxIterations: { min: 1, max: 50 },
  runTimeoutMs: { min: 30_000, max: 14 * 60_000 },
  maxTotalTokens: { min: 50_000, max: 1_000_000 },
  maxPatchBytes: { min: 1_000, max: 1_000_000 },
} as const;

/** Bornes de lecture des outils (pas de variable : elles suivent les limites de résultat de l'agent). */
export const CASTOR_READ_LIMITS = {
  /** Lignes rendues au plus par `read_file`. */
  maxReadLines: 800,
  /** Entrées rendues au plus par `list_tree`. */
  maxTreeEntries: 500,
  /** Occurrences rendues au plus par `search_repo`. */
  maxSearchResults: 50,
} as const;

type Env = Readonly<Record<string, string | undefined>>;

function readInteger(env: Env, name: string, fallback: number, bounds: { min: number; max: number }, warnings: string[]): number {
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
    maxTotalTokens: readInteger(env, "CASTOR_MAX_TOTAL_TOKENS", CASTOR_DEFAULTS.maxTotalTokens, CASTOR_BOUNDS.maxTotalTokens, warnings),
    planFirst: readSwitch(env, "CASTOR_PLAN_FIRST", warnings),
    ciRepair: readSwitch(env, "CASTOR_CI_REPAIR", warnings),
    maxPatchBytes: readInteger(env, "CASTOR_MAX_PATCH_BYTES", CASTOR_DEFAULTS.maxPatchBytes, CASTOR_BOUNDS.maxPatchBytes, warnings),
    warnings,
  };
}

/** Réglages lus par les outils à chaque appel. */
export function castorToolSettings(env: Env = process.env): Pick<CastorConfig, "planFirst" | "ciRepair" | "maxPatchBytes"> {
  const { planFirst, ciRepair, maxPatchBytes } = loadCastorConfig(env);
  return { planFirst, ciRepair, maxPatchBytes };
}
