/**
 * Une exécution de Castor : ce que le socle (ou le harnais d'evals) doit fournir, et ce que
 * Castor lui rend. Aucune dépendance au socle ici : l'adaptateur (`socle.ts`) fait le lien.
 *
 * Le socle fournit, par exécution :
 * - le transport vers Orqea, déjà lié au jeton `pod` de la requête (le modèle ne le voit jamais) ;
 * - un journal (le socle y ajoute agent, utilisateur, corrélation) ;
 * - éventuellement les secrets de la requête à masquer en sortie (le jeton `pod`).
 * Castor rend les outils (format neutre) et `finalize`, à appeler quand la boucle s'arrête.
 */

import type { CastorConfig } from "./config.js";
import {
  CastorOrqeaApi,
  castorToolsFor,
  createCastorSession,
  createRedactor,
  executeCastorTool,
  finalizeCastorRun,
  type CastorLogger,
  type CastorToolDeps,
  type CastorToolResult,
  type ExecutionEnd,
  type OrqeaTransport,
  type SessionOutcome,
  type ToolEffect,
  type ToolInputSchema,
  type ToolLevel,
} from "./tools.js";

export interface CastorHost {
  transport: OrqeaTransport;
  logger: CastorLogger;
  /** Valeurs exactes à masquer dans toute sortie d'outil (par exemple le jeton `pod`). */
  secrets?: readonly string[];
  now?: () => number;
}

/** Outil au format neutre : nom, description, schéma, niveau, handler (ce qu'attend le registre du socle). */
export interface NeutralTool {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
  level: ToolLevel;
  effect: ToolEffect;
  handler(args: unknown): Promise<CastorToolResult>;
}

export interface CastorExecution {
  deps: CastorToolDeps;
  tools: NeutralTool[];
  /** À appeler à la fin de la boucle : enregistre l'issue du run s'il est resté ouvert. */
  finalize(end: ExecutionEnd): Promise<SessionOutcome | null>;
}

export function createCastorExecution(host: CastorHost, config: CastorConfig): CastorExecution {
  const now = host.now ?? (() => Date.now());
  const deps: CastorToolDeps = {
    api: new CastorOrqeaApi(host.transport),
    session: createCastorSession({ now: now(), timeoutMs: config.runTimeoutMs }),
    log: host.logger,
    config: config.tools,
    now,
    redactor: createRedactor(host.secrets ?? []),
  };
  const tools = castorToolsFor(config.tools).map(
    (spec): NeutralTool => ({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      level: spec.level,
      effect: spec.effect,
      handler: (args) => executeCastorTool(spec, args, deps),
    }),
  );
  return { deps, tools, finalize: (end) => finalizeCastorRun(deps, end) };
}
