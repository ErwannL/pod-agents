/**
 * Adaptateur de Tamis : ce qui MANQUE ENCORE au socle, et seulement cela.
 *
 * Tout le reste vient du socle : contexte utilisateur et délégation (`@pod/core`),
 * client Orqea et catalogue de routes, registre et format des outils (`@pod/tools`),
 * propositions (`@pod/proposals`), fournisseurs de modèles, journalisation, type de
 * l'événement d'exécution différée (`@pod/gateway`).
 *
 * Chaque élément ci-dessous dit ce qu'il attend du socle ; le jour où le socle le
 * fournit, l'élément disparaît d'ici. Voir aussi `DECISIONS.md`, « Rebranchement sur
 * le socle ».
 */
import type { Delegation, LinkPolicy, Logger, OrqeaClient, ResolvedModel, UserContext } from "@pod/core";
import type { RunEvent } from "@pod/gateway";
import { tamis } from "@pod/tools";

const { entier } = tamis;
type Result<T, E extends string = string> = tamis.Result<T, E>;

// ---------------------------------------------------------------------------
// 1. Délégation : réglages de l'agent et date de création
//    Fournis par le socle : `Delegation.options` (réglages saisis à l'écran de délégation,
//    lus par la passerelle dans la réponse d'Orqea). Tamis n'en garde que ses clés
//    (`tamis.*`).
//    ATTENDU DU SOCLE : `Delegation.createdAt` (ISO). La passerelle ne garde que les champs
//    connus de la délégation (`parseDelegationGrant`) : un `createdAt` envoyé par Orqea
//    est perdu. En attendant, Tamis le lit dans ses réglages (`tamis.cree_le`), et prend
//    `createdAt` s'il apparaît un jour dans l'objet délégation.
// ---------------------------------------------------------------------------

export type ValeurOption = string | number | boolean;

/** Réglage de Tamis qui porte la date de création de la délégation, faute de `Delegation.createdAt`. */
export const OPTION_CREE_LE = "tamis.cree_le";

export interface ExtrasDelegation {
  readonly createdAt?: string;
  readonly options: Readonly<Record<string, ValeurOption>>;
}

function dateIso(valeur: unknown): string | undefined {
  return typeof valeur === "string" && valeur.length <= 40 && !Number.isNaN(Date.parse(valeur)) ? new Date(valeur).toISOString() : undefined;
}

export function extrasDelegation(delegation: Delegation): ExtrasDelegation {
  const options: Record<string, ValeurOption> = {};
  for (const [cle, valeur] of Object.entries(delegation.options ?? {})) {
    if (/^tamis\.[a-z_]{1,40}$/.test(cle) && ["string", "number", "boolean"].includes(typeof valeur)) options[cle] = valeur;
  }
  const brut = delegation as unknown as Record<string, unknown>;
  const createdAt = dateIso(brut["createdAt"]) ?? dateIso(options[OPTION_CREE_LE]);
  return { ...(createdAt ? { createdAt } : {}), options };
}

// ---------------------------------------------------------------------------
// 2. Événement d'exécution différée
//    Le type vient du socle (`RunEvent` de `@pod/gateway`, `POST /agents/tamis/runs`).
//    ATTENDU DU SOCLE : la chaîne causale de l'action (`via`, agents par lesquels elle
//    est passée) et le type d'auteur (humain, agent, règle). Sans eux, Tamis ne peut
//    pas reconnaître dans l'événement une action qu'il a causée ; il s'en remet à
//    `source` (une carte créée par une règle ou un agent n'est jamais triée) et aux
//    révisions qu'il a produites.
// ---------------------------------------------------------------------------

export type EvenementOrqea = RunEvent;

/** Événement validé par Tamis : ids entiers d'Orqea, révision et source obligatoires. */
export interface EvenementCarte {
  readonly type: string;
  readonly boardId: number;
  readonly listId: number;
  readonly cardId: number;
  readonly revision: number;
  readonly source: string;
  /** Auteur de l'action (id Orqea), s'il est donné. */
  readonly actor: string | null;
}

/** Valide la charge utile reçue (forme `RunEvent` du socle) ; rien n'est supposé. */
export function versEvenementCarte(brut: unknown): Result<EvenementCarte, "evenement_invalide"> {
  if (typeof brut !== "object" || brut === null || Array.isArray(brut)) return tamis.fail("evenement_invalide");
  const e = brut as Partial<Record<keyof RunEvent, unknown>>;
  const boardId = entier(e.boardId);
  const listId = entier(e.listId);
  const cardId = entier(e.cardId);
  const { type, revision, source, actor } = e;
  if (
    typeof type !== "string" ||
    !/^[a-z]+(?:[._][a-z]+)+$/.test(type) ||
    !boardId ||
    !listId ||
    !cardId ||
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    revision < 0 ||
    typeof source !== "string" ||
    !/^[a-z][a-z0-9_-]{1,31}$/.test(source) ||
    (actor !== undefined && (typeof actor !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(actor)))
  ) {
    return tamis.fail("evenement_invalide");
  }
  return tamis.ok({ type, boardId, listId, cardId, revision, source, actor: actor ?? null });
}

/** Forme `RunEvent` d'un événement de Tamis (file d'attente, rattrapage, tests). */
export function versEvenementOrqea(e: EvenementCarte): EvenementOrqea {
  return {
    type: e.type,
    boardId: String(e.boardId),
    listId: String(e.listId),
    cardId: String(e.cardId),
    revision: e.revision,
    source: e.source,
    ...(e.actor ? { actor: e.actor } : {}),
  };
}

// ---------------------------------------------------------------------------
// 3. Quota IA du plan pour une exécution différée
//    ATTENDU DU SOCLE : le quota du plan (`PlanQuota` de la passerelle,
//    `POST /api/pod/ai-executions`) exposé aux exécutions différées, avec une
//    vérification AVANT l'appel au modèle (le tri est suspendu, pas perdu). La
//    passerelle n'a aujourd'hui que `consume(ctx, agentId)`, au moment du chat.
// ---------------------------------------------------------------------------

export interface UsageModele {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface AiQuota {
  check(ctx: UserContext): Promise<Result<true, "quota_exhausted">>;
  consume(ctx: UserContext, usage: UsageModele): Promise<void>;
}

// ---------------------------------------------------------------------------
// 4. Notifications Orqea (résumé quotidien, suspension pour quota)
//    ATTENDU DU SOCLE : un notifieur vers les notifications Orqea de l'utilisateur.
// ---------------------------------------------------------------------------

export interface Notification {
  readonly kind: "summary" | "alert";
  readonly title: string;
  /** Texte brut, sans contenu de carte. */
  readonly body: string;
  /** Incident (quota épuisé…) : signalé une fois par jour au plus. */
  readonly incident?: boolean;
}

export interface Notifier {
  notify(ctx: UserContext, notification: Notification): Promise<void>;
}

// ---------------------------------------------------------------------------
// 5. Horloge injectée (plafond journalier, période d'essai, 7 jours d'annulation)
//    ATTENDU DU SOCLE : une horloge partagée (le socle n'a que des `now?: () => Date`
//    épars).
// ---------------------------------------------------------------------------

export interface Clock {
  now(): Date;
}

// ---------------------------------------------------------------------------
// 6. Point d'extension des agents différés
//    ATTENDU DU SOCLE : `defineAgent` ne déclare que la configuration ; la passerelle
//    répond 501 à `POST /agents/:id/runs` tant qu'aucun `DeferredRunner` n'est branché.
//    Il manque : la fabrique de l'agent (services du socle → crochets), les crochets
//    `event` / `schedule`, les routes propres à un agent (bandeau de carte, journal,
//    annulation), l'effacement d'un compte et la purge à 90 jours, et le stockage
//    persistant (base du Pod, Redis). Tamis les déclare ici, la passerelle les branchera.
// ---------------------------------------------------------------------------

export interface AgentRuntime {
  readonly orqea: OrqeaClient;
  /** `ModelResolver.resolve(ctx, { model, recommendedModel, effort })` du socle, pour cet agent. */
  resolveModel(ctx: UserContext): Promise<ResolvedModel>;
  readonly quota: AiQuota;
  readonly notifier: Notifier;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly links: LinkPolicy;
  readonly environment: "test" | "development" | "production";
}

export interface RunOutcome {
  readonly status: string;
  readonly reason?: string;
}

export interface AgentRouteRequest {
  /** Contexte de l'utilisateur connecté (jeton `pod` du front, déclencheur `chat`). */
  readonly ctx: UserContext;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
}

export interface AgentRouteResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface AgentRoute {
  readonly method: "GET" | "POST";
  /** Chemin relatif à `/agents/<id>`, paramètres `:nom`. */
  readonly path: string;
  readonly handler: (request: AgentRouteRequest) => Promise<AgentRouteResponse>;
}

export interface AgentHooks {
  readonly onEvent?: (ctx: UserContext, event: unknown) => Promise<RunOutcome>;
  readonly onSchedule?: (ctx: UserContext) => Promise<RunOutcome>;
  readonly routes?: readonly AgentRoute[];
  /** Effacement d'un compte Orqea (id du socle). */
  readonly eraseUserData?: (userId: string) => Promise<void>;
  /** Purge des données plus anciennes que la date ; rend le nombre d'éléments retirés. */
  readonly purge?: (before: Date) => Promise<number>;
}
