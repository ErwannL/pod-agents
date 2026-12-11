/**
 * Instance de Tamis : ce que la passerelle branche (déclencheurs, routes,
 * effacement, purge), construit à partir des services du socle et du stockage.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BilanLot } from "./runs.js";
import { lotHoraire, traiterEvenement } from "./runs.js";
import type { ContexteTamis, DependancesTamis, IssueRun } from "./pipeline.js";
import { completerDependances } from "./pipeline.js";
import { routesTamis } from "./routes.js";
import type { AgentHooks, AgentRuntime, RunOutcome, UserContext } from "./socle.js";
import type { StockageTamis } from "./stockage.js";
import { creerStockageMemoire } from "./stockage-memoire.js";
import { ajouterJours } from "./config.js";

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
