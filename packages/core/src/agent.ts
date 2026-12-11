// Déclaration d'un agent en une configuration (cahier, « Socle commun »).
//
//   export default defineAgent({
//     id: "kea", name: "Kéa", model: "auto", systemPrompt: "./prompt.md",
//     tools: ["list_my_tasks", "get_task"], maxIterations: 8, triggers: ["chat"],
//   });
//
// `defineAgent` valide la configuration et la gèle ; `loadAgentsFromDirectory` lit les prompts et
// vérifie que chaque dossier `agents/<id>/` déclare bien l'agent `<id>`.

import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { TRIGGERS, deepFreeze, type Trigger } from "./context.ts";
import { DEFERRED_TRIGGERS, type DeferredHandler, type DeferredTrigger } from "./deferred.ts";
import { ConfigError } from "./errors.ts";
import type { ResultLimits } from "./guardrails.ts";
import { DEFAULT_RUN_LIMITS, HARD_RUN_LIMITS, STANDARD_RUN_LIMITS, type RunLimits } from "./limits.ts";
import type { Effort } from "./model/types.ts";

/** Outils jamais enregistrables (SEC-04) : passe-plat du connecteur MCP, requêtes libres. */
export const FORBIDDEN_TOOL_NAMES: ReadonlySet<string> = new Set(["orqea_api", "http_request", "fetch_url", "sql_query", "run_sql"]);

export interface AgentConfig {
  /** Identifiant minuscule sans accent (`kea`), aussi nom du dossier. */
  id: string;
  /** Nom affiché, avec accents (`Kéa`). */
  name: string;
  /** `auto` (résolu comme dans Orqea) ou un modèle imposé si le cahier le justifie. */
  model: "auto" | (string & {});
  /** Chemin du prompt relatif au dossier de l'agent (`./prompt.md`), ou le texte lui-même. */
  systemPrompt: string;
  /** Noms des outils de `@pod/tools` (snake_case, verbe d'abord) : ceux de la conversation (`chat`). */
  tools: readonly string[];
  /**
   * Outils d'un déclencheur différé, À LA PLACE de `tools` pour ce déclencheur (ex. les écritures
   * `delegated` d'un rapport programmé, que la conversation ne voit jamais). Absent = `tools`.
   */
  toolsByTrigger?: Partial<Record<DeferredTrigger, readonly string[]>>;
  /** Tours du modèle au plus, 8 par défaut. */
  maxIterations?: number;
  /** `chat` (interactif), `schedule` et `event` (différés, sous délégation SEC-14). */
  triggers: readonly Trigger[];
  /** Phrase affichée dans `GET /agents`. */
  description?: string;
  /** Modèle recommandé quand une clé Anthropic est disponible. */
  recommendedModel?: string;
  /** Effort du modèle (Anthropic), `medium` par défaut. */
  effort?: Effort;
  /** Version semver de l'agent (`kea@1.0.0`). */
  version?: string;
  /** Messages par utilisateur et par jour pour cet agent (plafond du Pod, en plus du quota du plan). */
  dailyLimit?: number;
  /** Plans Orqea qui ont accès à l'agent ; absent = tous. */
  plans?: readonly string[];
  /** Autres plafonds de l'exécution (SEC-16). */
  limits?: Partial<Omit<RunLimits, "maxIterations">>;
  /**
   * Justification d'une dérogation aux plafonds standard (plus de 20 itérations, 150 000 jetons ou
   * 2 min), avec renvoi au cahier de l'agent. Exigée dès qu'un plafond standard est dépassé ;
   * les plafonds absolus (`HARD_RUN_LIMITS`) ne sont jamais dépassables.
   */
  limitsRationale?: string;
  /** Garde-fous des résultats d'outils. */
  resultLimits?: Partial<ResultLimits>;
  /**
   * Relecture de la réponse finale, après le dernier tour du modèle (ex. Écho : vérifier que chaque
   * chiffre et chaque lien viennent des outils). Ne réécrit pas ce qui a déjà été diffusé : elle peut
   * ajouter un avertissement. Appelée seulement quand l'exécution s'est terminée normalement.
   */
  reviewAnswer?: AnswerReviewer;
  /**
   * Traitement propre à l'agent pour un déclencheur différé, appelé par l'exécuteur de la passerelle
   * À LA PLACE de `runAgent` (ex. Écho : rédiger, vérifier, puis déposer). Absent : l'exécuteur lance
   * `runAgent` avec les outils du déclencheur. Voir `DeferredRunInput`.
   */
  runDeferred?: DeferredHandler;
}

/** Ce que reçoit la relecture de la réponse finale. */
export interface AnswerToReview {
  /** Texte envoyé à l'utilisateur (déjà filtré), messages du socle exclus. */
  readonly text: string;
  /** Résultats d'outils de l'exécution, dans l'ordre, tels que vus par le modèle. */
  readonly toolResults: readonly { readonly name: string; readonly content: string; readonly isError: boolean }[];
  readonly locale: string;
  /** Message de l'utilisateur (ou consigne du déclencheur) qui a lancé l'exécution. */
  readonly input: string;
  /** Origine publique d'Orqea (`https://orqea.dev`) : les liens légitimes commencent par elle. */
  readonly publicOrigin: string;
}

/** Verdict de la relecture : des problèmes à journaliser et, au besoin, un avertissement à ajouter. */
export interface AnswerReview {
  /** Problèmes détectés (codes courts, sans contenu de carte : ils sont journalisés). */
  readonly issues?: readonly string[];
  /** Texte ajouté à la fin de la réponse (filtré comme le reste, SEC-10). */
  readonly append?: string;
}

export type AnswerReviewer = (answer: AnswerToReview) => AnswerReview | Promise<AnswerReview>;

const BRAND: unique symbol = Symbol.for("pod.agentDefinition");

export interface AgentDefinition extends Readonly<Omit<AgentConfig, "limits" | "maxIterations" | "effort" | "dailyLimit">> {
  readonly maxIterations: number;
  readonly effort: Effort;
  readonly dailyLimit: number;
  readonly limits: Readonly<RunLimits>;
  readonly [BRAND]: true;
}

export interface LoadedAgent extends AgentDefinition {
  /** Texte du prompt système, lu depuis le fichier. */
  readonly systemPromptText: string;
}

const ID = /^[a-z][a-z0-9-]{1,31}$/;
const TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
export const DEFAULT_DAILY_LIMIT = 30;

export function defineAgent(config: AgentConfig): AgentDefinition {
  if (!ID.test(config.id)) throw new ConfigError(`Identifiant d'agent invalide : « ${config.id} » (minuscules sans accent).`);
  if (!config.name?.trim()) throw new ConfigError(`Agent ${config.id} : nom affiché manquant.`);
  if (!config.systemPrompt?.trim()) throw new ConfigError(`Agent ${config.id} : prompt système manquant.`);
  if (typeof config.model !== "string" || !config.model.trim()) throw new ConfigError(`Agent ${config.id} : modèle manquant.`);
  if (!Array.isArray(config.tools) || config.tools.length === 0) {
    throw new ConfigError(`Agent ${config.id} : au moins un outil est requis.`);
  }
  assertToolNames(config.id, config.tools);
  if (!Array.isArray(config.triggers) || config.triggers.length === 0) {
    throw new ConfigError(`Agent ${config.id} : au moins un déclencheur est requis.`);
  }
  for (const t of config.triggers) {
    if (!TRIGGERS.includes(t)) throw new ConfigError(`Agent ${config.id} : déclencheur inconnu « ${String(t)} ».`);
  }
  const toolsByTrigger: Partial<Record<DeferredTrigger, string[]>> = {};
  for (const [trigger, names] of Object.entries(config.toolsByTrigger ?? {})) {
    if (!DEFERRED_TRIGGERS.includes(trigger as DeferredTrigger) || !config.triggers.includes(trigger as Trigger)) {
      throw new ConfigError(`Agent ${config.id} : toolsByTrigger « ${trigger} » n'est pas un déclencheur différé de l'agent.`);
    }
    if (!Array.isArray(names) || names.length === 0) throw new ConfigError(`Agent ${config.id} : toolsByTrigger « ${trigger} » vide.`);
    assertToolNames(config.id, names);
    toolsByTrigger[trigger as DeferredTrigger] = [...names];
  }
  if (config.runDeferred !== undefined) {
    if (typeof config.runDeferred !== "function") throw new ConfigError(`Agent ${config.id} : runDeferred doit être une fonction.`);
    if (!config.triggers.some((t) => t !== "chat")) {
      throw new ConfigError(`Agent ${config.id} : runDeferred sans déclencheur différé (schedule ou event).`);
    }
  }
  const maxIterations = config.maxIterations ?? DEFAULT_RUN_LIMITS.maxIterations;
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > HARD_RUN_LIMITS.maxIterations) {
    throw new ConfigError(`Agent ${config.id} : maxIterations doit être un entier entre 1 et ${HARD_RUN_LIMITS.maxIterations}.`);
  }
  for (const [key, value] of Object.entries(config.limits ?? {})) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new ConfigError(`Agent ${config.id} : plafond ${key} invalide.`);
    }
  }
  const capped = { maxIterations, ...(config.limits ?? {}) } as Partial<RunLimits>;
  let derogation = false;
  for (const key of Object.keys(HARD_RUN_LIMITS) as (keyof typeof HARD_RUN_LIMITS)[]) {
    const value = capped[key];
    if (value === undefined) continue;
    if (value > HARD_RUN_LIMITS[key]) {
      throw new ConfigError(`Agent ${config.id} : ${key} dépasse le plafond absolu (${HARD_RUN_LIMITS[key]}).`);
    }
    if (value > STANDARD_RUN_LIMITS[key]) derogation = true;
  }
  if (derogation && !config.limitsRationale?.trim()) {
    throw new ConfigError(`Agent ${config.id} : dépasser un plafond standard exige limitsRationale (renvoi au cahier).`);
  }
  const dailyLimit = config.dailyLimit ?? DEFAULT_DAILY_LIMIT;
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1) throw new ConfigError(`Agent ${config.id} : dailyLimit invalide.`);
  if (config.reviewAnswer !== undefined && typeof config.reviewAnswer !== "function") {
    throw new ConfigError(`Agent ${config.id} : reviewAnswer doit être une fonction.`);
  }
  const limits: RunLimits = { ...DEFAULT_RUN_LIMITS, ...(config.limits ?? {}), maxIterations };
  const { limits: _l, ...rest } = config;
  return deepFreeze({
    ...rest,
    tools: [...config.tools],
    ...(config.toolsByTrigger ? { toolsByTrigger } : {}),
    triggers: [...config.triggers],
    maxIterations,
    effort: config.effort ?? "medium",
    dailyLimit,
    limits,
    [BRAND]: true as const,
  });
}

function assertToolNames(agentId: string, names: readonly string[]): void {
  const seen = new Set<string>();
  for (const tool of names) {
    if (FORBIDDEN_TOOL_NAMES.has(tool)) throw new ConfigError(`Agent ${agentId} : l'outil « ${tool} » est interdit (SEC-04).`);
    if (!TOOL_NAME.test(tool)) throw new ConfigError(`Agent ${agentId} : nom d'outil invalide « ${tool} » (snake_case, verbe d'abord).`);
    if (seen.has(tool)) throw new ConfigError(`Agent ${agentId} : outil « ${tool} » déclaré deux fois.`);
    seen.add(tool);
  }
}

/** Outils d'un agent pour un déclencheur : `toolsByTrigger[trigger]` en différé s'il est déclaré, sinon `tools`. */
export function toolsFor(agent: Pick<AgentConfig, "tools" | "toolsByTrigger">, trigger: Trigger): readonly string[] {
  if (trigger === "chat") return agent.tools;
  return agent.toolsByTrigger?.[trigger] ?? agent.tools;
}

/** Tous les outils qu'un agent peut utiliser, tous déclencheurs confondus (vérifiés au démarrage). */
export function allToolsOf(agent: Pick<AgentConfig, "tools" | "toolsByTrigger">): readonly string[] {
  return [...new Set([...agent.tools, ...Object.values(agent.toolsByTrigger ?? {}).flatMap((names) => [...(names ?? [])])])];
}

export function isAgentDefinition(value: unknown): value is AgentDefinition {
  return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[BRAND] === true;
}

/** Lit le prompt d'un agent (chemin relatif à son dossier) et renvoie l'agent chargé. */
export async function loadAgent(definition: AgentDefinition, agentDir: string): Promise<LoadedAgent> {
  const ref = definition.systemPrompt;
  let text = ref;
  if (/^\.{1,2}\//.test(ref) || /\.md$/.test(ref)) {
    const path = resolve(agentDir, ref);
    if (!path.startsWith(resolve(agentDir) + sep)) throw new ConfigError(`Agent ${definition.id} : prompt hors de son dossier.`);
    text = await readFile(path, "utf8");
  }
  if (!text.trim()) throw new ConfigError(`Agent ${definition.id} : prompt système vide.`);
  return deepFreeze({ ...definition, systemPromptText: text.trim() }) as LoadedAgent;
}

/**
 * Charge tous les agents d'un dossier : chaque sous-dossier qui contient `agent.ts` (ou `agent.js`)
 * doit exporter par défaut un `defineAgent(...)` dont l'id est le nom du dossier.
 */
export async function loadAgentsFromDirectory(dir: string): Promise<LoadedAgent[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const agents: LoadedAgent[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const agentDir = join(dir, entry.name);
    const file = await firstExisting([join(agentDir, "agent.ts"), join(agentDir, "agent.js")]);
    if (!file) continue;
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    if (!isAgentDefinition(mod.default)) {
      throw new ConfigError(`${file} doit exporter par défaut defineAgent({...}).`);
    }
    if (mod.default.id !== entry.name) {
      throw new ConfigError(`${file} déclare l'agent « ${mod.default.id} » au lieu de « ${entry.name} ».`);
    }
    agents.push(await loadAgent(mod.default, agentDir));
  }
  return agents;
}

async function firstExisting(paths: string[]): Promise<string | null> {
  for (const p of paths) {
    try {
      if ((await stat(p)).isFile()) return p;
    } catch {
      // absent
    }
  }
  return null;
}
