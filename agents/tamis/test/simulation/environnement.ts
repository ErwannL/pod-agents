/**
 * Banc d'essai : Orqea simulé derrière le vrai client Orqea du socle, Tamis branché
 * dessus avec un stockage en mémoire, une horloge manuelle, un quota, des
 * notifications et le journal en mémoire du socle (`createMemoryLogger`).
 */
import { createMemoryLogger, type Effort, type ModelProvider, type UserContext } from "@pod/core";
import { tamis as outilsTamis } from "@pod/tools";
import type { ConfigTamis } from "../../src/config.ts";
import type { AiQuota, Clock, Notification, UsageModele } from "../../src/socle.ts";
import type { StockageTamis } from "../../src/stockage.ts";
import { creerStockageMemoire } from "../../src/stockage-memoire.ts";
import type { Tamis } from "../../src/tamis.ts";
import { creerTamis, lirePromptTamis } from "../../src/tamis.ts";
import type { MondeDemo } from "./monde-demo.ts";
import { creerMondeDemo } from "./monde-demo.ts";
import type { OrqeaSimule } from "./orqea-simule.ts";

export class HorlogeManuelle implements Clock {
  private instant: number;
  constructor(depart: string | Date) {
    this.instant = new Date(depart).getTime();
  }
  now(): Date {
    return new Date(this.instant);
  }
  avancer(ms: number): void {
    this.instant += ms;
  }
  avancerJours(jours: number): void {
    this.avancer(jours * 86_400_000);
  }
  fixer(date: string | Date): void {
    this.instant = new Date(date).getTime();
  }
}

/** Quota du plan, par utilisateur Orqea (ids entiers d'Orqea, en texte dans le socle). */
export class QuotaSimule implements AiQuota {
  readonly epuises = new Set<number>();
  readonly consommations: { userId: number; usage: UsageModele }[] = [];
  async check(ctx: UserContext) {
    return this.epuises.has(Number(ctx.user.id)) ? outilsTamis.fail("quota_exhausted" as const) : outilsTamis.ok(true as const);
  }
  async consume(ctx: UserContext, usage: UsageModele) {
    this.consommations.push({ userId: Number(ctx.user.id), usage });
  }
}

export type EntreeJournal = Record<string, unknown>;

export interface Environnement {
  readonly monde: MondeDemo;
  readonly orqea: OrqeaSimule;
  readonly tamis: Tamis;
  readonly stockage: StockageTamis;
  readonly horloge: HorlogeManuelle;
  readonly quota: QuotaSimule;
  /** Lignes du journal du socle (liste blanche de champs appliquée). */
  journaux(): EntreeJournal[];
  readonly notifications: { userId: number; notification: Notification }[];
  /** Modèle utilisé à la prochaine exécution (remplaçable en cours de test). */
  modele: ModelProvider;
  /** Nom du modèle résolu (`ResolvedModel.model`). */
  nomModele: string;
  effort?: Effort;
  /** Contexte d'une exécution différée, avec un jeton frais de la délégation. */
  ctxDelegue(delegationId: string): UserContext;
  /** Contexte d'un utilisateur connecté (routes du front). */
  ctxUtilisateur(userId: number): UserContext;
}

function nomDe(modele: ModelProvider): string {
  return "nom" in modele && typeof modele.nom === "string" ? modele.nom : modele.id;
}

export function creerEnvironnement(options: {
  modele: ModelProvider;
  nomModele?: string;
  effort?: Effort;
  depart?: string;
  config?: Partial<ConfigTamis>;
  stockage?: StockageTamis;
  modeleIndisponible?: boolean;
}): Environnement {
  const horloge = new HorlogeManuelle(options.depart ?? "2026-12-10T09:00:00Z");
  const monde = creerMondeDemo(() => horloge.now());
  const quota = new QuotaSimule();
  const logger = createMemoryLogger("debug");
  const notifications: { userId: number; notification: Notification }[] = [];
  const stockage = options.stockage ?? creerStockageMemoire(() => horloge.now());
  let compteur = 0;
  let nomImpose = options.nomModele;
  const env: Environnement = {
    monde,
    orqea: monde.orqea,
    stockage,
    horloge,
    quota,
    journaux: () => logger.entries(),
    notifications,
    modele: options.modele,
    get nomModele() {
      return nomImpose ?? nomDe(env.modele);
    },
    set nomModele(nom: string) {
      nomImpose = nom;
    },
    ...(options.effort ? { effort: options.effort } : {}),
    tamis: undefined as unknown as Tamis,
    ctxDelegue: (delegationId) => monde.orqea.contexte(monde.orqea.emettreJetonDelegue(delegationId), `corr-${delegationId}`),
    ctxUtilisateur: (userId) => monde.orqea.contexte(monde.orqea.emettreJeton(userId), `corr-u${userId}`),
  };
  const tamis = creerTamis({
    orqea: monde.orqea.client(),
    resolveModel: async () => {
      if (options.modeleIndisponible) throw new Error("Aucune source de modèle pour cet utilisateur.");
      return { provider: env.modele, model: env.nomModele, source: "orqea_auto", ...(env.effort ? { effort: env.effort } : {}) };
    },
    quota,
    notifier: {
      async notify(ctx, notification) {
        notifications.push({ userId: Number(ctx.user.id), notification });
      },
    },
    logger,
    clock: horloge,
    stockage,
    systemPrompt: lirePromptTamis(),
    ...(options.config ? { config: options.config } : {}),
    nouvelId: (prefixe) => `${prefixe}_${String(++compteur).padStart(5, "0")}`,
  });
  (env as { tamis: Tamis }).tamis = tamis;
  return env;
}
