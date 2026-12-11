/**
 * Banc d'essai : Orqea simulé, Tamis branché dessus avec un stockage en mémoire,
 * une horloge manuelle, un quota, des notifications et des journaux capturés.
 */
import type { ConfigTamis } from "../src/config.js";
import type {
  AiQuota,
  Clock,
  LogEntry,
  ModelClient,
  ModelUsage,
  Notification,
  UserContext,
} from "../src/socle.js";
import { fail, ok } from "../src/socle.js";
import type { StockageTamis } from "../src/stockage.js";
import { creerStockageMemoire } from "../src/stockage-memoire.js";
import type { Tamis } from "../src/tamis.js";
import { creerTamis, lirePromptTamis } from "../src/tamis.js";
import type { MondeDemo } from "./monde-demo.js";
import { creerMondeDemo } from "./monde-demo.js";
import type { OrqeaSimule } from "./orqea-simule.js";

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

export class QuotaSimule implements AiQuota {
  readonly epuises = new Set<number>();
  readonly consommations: { userId: number; usage: ModelUsage }[] = [];
  async check(ctx: UserContext) {
    return this.epuises.has(ctx.user.id) ? fail("quota_exhausted" as const) : ok(true as const);
  }
  async consume(ctx: UserContext, usage: ModelUsage) {
    this.consommations.push({ userId: ctx.user.id, usage });
  }
}

export interface Environnement {
  readonly monde: MondeDemo;
  readonly orqea: OrqeaSimule;
  readonly tamis: Tamis;
  readonly stockage: StockageTamis;
  readonly horloge: HorlogeManuelle;
  readonly quota: QuotaSimule;
  readonly journaux: LogEntry[];
  readonly notifications: { userId: number; notification: Notification }[];
  /** Modèle utilisé à la prochaine exécution (remplaçable en cours de test). */
  modele: ModelClient;
  /** Contexte d'une exécution différée, avec un jeton frais de la délégation. */
  ctxDelegue(delegationId: string): UserContext;
  /** Contexte d'un utilisateur connecté (routes du front). */
  ctxUtilisateur(userId: number): UserContext;
}

export function creerEnvironnement(options: {
  modele: ModelClient;
  depart?: string;
  config?: Partial<ConfigTamis>;
  stockage?: StockageTamis;
  modeleIndisponible?: boolean;
}): Environnement {
  const horloge = new HorlogeManuelle(options.depart ?? "2026-12-10T09:00:00Z");
  const monde = creerMondeDemo(() => horloge.now());
  const quota = new QuotaSimule();
  const journaux: LogEntry[] = [];
  const notifications: { userId: number; notification: Notification }[] = [];
  const stockage = options.stockage ?? creerStockageMemoire(() => horloge.now());
  let compteur = 0;
  const env: Environnement = {
    monde,
    orqea: monde.orqea,
    stockage,
    horloge,
    quota,
    journaux,
    notifications,
    modele: options.modele,
    tamis: undefined as unknown as Tamis,
    ctxDelegue: (delegationId) => monde.orqea.contexte(monde.orqea.emettreJetonDelegue(delegationId), `corr-${delegationId}`),
    ctxUtilisateur: (userId) => monde.orqea.contexte(monde.orqea.emettreJeton(userId), `corr-u${userId}`),
  };
  const tamis = creerTamis({
    orqea: monde.orqea,
    resolveModel: async () => (options.modeleIndisponible ? fail("unavailable" as const) : ok(env.modele)),
    quota,
    notifier: {
      async notify(ctx, notification) {
        notifications.push({ userId: ctx.user.id, notification });
      },
    },
    logger: { log: (entree) => journaux.push(entree) },
    clock: horloge,
    stockage,
    systemPrompt: lirePromptTamis(),
    ...(options.config ? { config: options.config } : {}),
    nouvelId: (prefixe) => `${prefixe}_${String(++compteur).padStart(5, "0")}`,
  });
  (env as { tamis: Tamis }).tamis = tamis;
  return env;
}
