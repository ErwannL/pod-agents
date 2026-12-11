/**
 * Instance de Tamis branchée directement sur le client Orqea du socle : routes de
 * l'interface, effacement, purge (ce que la passerelle ne branche pas encore, voir
 * `socle.ts`, point 6), et les mêmes déclencheurs que sous l'exécuteur, pour les tests
 * et l'eval.
 *
 * Les déclencheurs de production passent par l'exécuteur différé : `runDeferred` dans
 * `agent.ts`, branché dans `differe.ts`. `creerTamisDepuisRuntime` est ce qu'appellera la
 * fabrique des routes d'agent quand le socle l'aura.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { UserContext } from "@pod/core";
import { ajouterJours } from "./config.ts";
import type { ContexteTamis, DependancesTamis, IssueRun } from "./pipeline.ts";
import { completerDependances } from "./pipeline.ts";
import { routesTamis } from "./routes.ts";
import type { BilanLot } from "./runs.ts";
import { lotHoraire, traiterEvenement } from "./runs.ts";
import type { AgentHooks, AgentRuntime } from "./socle.ts";
import type { StockageTamis } from "./stockage.ts";
import { creerStockageMemoire } from "./stockage-memoire.ts";

/** Prompt système de Tamis (`agents/tamis/prompt.md`). */
export function lirePromptTamis(): string {
  return readFileSync(fileURLToPath(new URL("../prompt.md", import.meta.url)), "utf8");
}

export interface Tamis extends AgentHooks {
  readonly contexte: ContexteTamis;
  traiterEvenement(ctx: UserContext, evenement: unknown): Promise<IssueRun>;
  lotHoraire(ctx: UserContext): Promise<BilanLot>;
}

export function creerTamis(deps: DependancesTamis): Tamis {
  const t = completerDependances(deps);
  return {
    contexte: t,
    traiterEvenement: (ctx, evenement) => traiterEvenement(t, ctx, evenement),
    lotHoraire: (ctx) => lotHoraire(t, ctx),
    routes: routesTamis(t),
    eraseUserData: (userId) => t.stockage.effacerUtilisateur(userId),
    purge: (avant) => t.stockage.purger(avant),
  };
}

/** Tamis branché sur les services du socle (ce que fera la fabrique des routes d'agent). */
export function creerTamisDepuisRuntime(runtime: AgentRuntime, stockage?: StockageTamis): Tamis {
  return creerTamis({
    orqea: runtime.orqea,
    resolveModel: (ctx) => runtime.resolveModel(ctx),
    quota: runtime.quota,
    notifier: runtime.notifier,
    logger: runtime.logger,
    clock: runtime.clock,
    links: runtime.links,
    stockage: stockagePourEnvironnement(runtime.environment, stockage),
    systemPrompt: lirePromptTamis(),
  });
}

/**
 * Stockage selon l'environnement. La mémoire ne vaut que pour les tests et le
 * développement : en production, l'implémentation persistante (base du Pod et
 * Redis) doit être fournie par le socle, sinon Tamis refuse de démarrer.
 */
export function stockagePourEnvironnement(
  environnement: AgentRuntime["environment"],
  persistant?: StockageTamis,
): StockageTamis {
  if (persistant) return persistant;
  if (environnement === "production") {
    throw new Error("Stockage persistant de Tamis non branché : attendu avec le socle (base du Pod et Redis).");
  }
  return creerStockageMemoire();
}

/** Date limite de conservation (90 jours par défaut). */
export function limiteRetention(maintenant: Date, jours: number): Date {
  return ajouterJours(maintenant, -jours);
}
