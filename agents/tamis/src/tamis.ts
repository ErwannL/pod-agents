/**
 * Instance de Tamis : ce que la passerelle branchera (déclencheurs, routes,
 * effacement, purge), construit à partir des services du socle et du stockage.
 *
 * `agent.ts` ne déclare que la configuration (`defineAgent` du socle) ; le socle n'a
 * pas encore de fabrique d'agent différé (voir `socle.ts`, point 6) :
 * `creerTamisDepuisRuntime` est ce que cette fabrique appellera.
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
import type { AgentHooks, AgentRuntime, RunOutcome } from "./socle.ts";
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

function versOutcome(issue: IssueRun): RunOutcome {
  return "motif" in issue ? { status: issue.statut, reason: issue.motif } : { status: issue.statut };
}

export function creerTamis(deps: DependancesTamis): Tamis {
  const t = completerDependances(deps);
  return {
    contexte: t,
    traiterEvenement: (ctx, evenement) => traiterEvenement(t, ctx, evenement),
    lotHoraire: (ctx) => lotHoraire(t, ctx),
    onEvent: async (ctx, evenement) => versOutcome(await traiterEvenement(t, ctx, evenement)),
    onSchedule: async (ctx) => {
      const bilan = await lotHoraire(t, ctx);
      return bilan.motif ? { status: bilan.statut, reason: bilan.motif } : { status: bilan.statut };
    },
    routes: routesTamis(t),
    eraseUserData: (userId) => t.stockage.effacerUtilisateur(userId),
    purge: (avant) => t.stockage.purger(avant),
  };
}

/** Tamis branché sur les services du socle (ce que fera la fabrique d'agent différé). */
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
