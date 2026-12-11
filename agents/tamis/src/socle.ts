/**
 * Adaptateur de Tamis au socle commun du Pod.
 *
 * CE FICHIER SERA REMPLACÉ par des ré-exports du vrai socle (`packages/core`,
 * `packages/tools`, `packages/proposals`) quand la branche `feat/core-socle` sera
 * fusionnée. Tout ce que Tamis importe du socle passe par ici, et seulement par ici :
 * le rebranchement se fait dans ce seul fichier (voir `agents/tamis/DECISIONS.md`,
 * section « Rebranchement sur le socle »).
 *
 * Les interfaces sont calquées sur `docs/cahier-des-charges.md`. Les ajouts propres
 * aux besoins de Tamis sont marqués « (besoin Tamis) » : ils ont été signalés au fil
 * du socle ou le sont dans le compte rendu de cette branche.
 *
 * Les quelques implémentations présentes (contexte figé, jeton masqué, garde des
 * niveaux d'outil, client HTTP minimal) ne sont là que pour rendre Tamis testable
 * sans le socle ; elles disparaîtront au profit de celles du socle.
 */

// ---------------------------------------------------------------------------
// Résultats
// ---------------------------------------------------------------------------

export type Result<T, E extends string = string> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: E; readonly message?: string };

export function ok<T>(data: T): { readonly ok: true; readonly data: T } {
  return { ok: true, data };
}

export function fail<E extends string>(
  error: E,
  message?: string,
): { readonly ok: false; readonly error: E; readonly message?: string } {
  return message === undefined ? { ok: false, error } : { ok: false, error, message };
}

// ---------------------------------------------------------------------------
// Jeton `pod` : opaque, jamais journalisé, jamais envoyé au modèle (SEC-11)
// ---------------------------------------------------------------------------

const MASQUE = "[jeton pod masqué]";
const valeursDesJetons = new WeakMap<PodToken, string>();

/**
 * Jeton `pod` frappé par Orqea. La valeur n'est lisible que par le client API
 * (`readPodToken`) : sérialiser, afficher ou journaliser l'objet ne donne que le masque.
 */
export class PodToken {
  private constructor() {}

  /** Réservé à la passerelle, qui reçoit le jeton d'Orqea. */
  static fromRaw(raw: string): PodToken {
    if (typeof raw !== "string" || raw.length === 0) {
      throw new Error("Jeton pod vide");
    }
    const jeton = new PodToken();
    valeursDesJetons.set(jeton, raw);
    return Object.freeze(jeton);
  }

  toString(): string {
    return MASQUE;
  }

  toJSON(): string {
    return MASQUE;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return MASQUE;
  }
}

/** Réservé au client API Orqea : seul endroit où la valeur du jeton est lue. */
export function readPodToken(token: PodToken): string {
  const valeur = valeursDesJetons.get(token);
  if (valeur === undefined) throw new Error("Jeton pod inconnu");
  return valeur;
}

// ---------------------------------------------------------------------------
// Contexte utilisateur : construit par la passerelle seule, immuable (SEC-01)
// ---------------------------------------------------------------------------

/** Geste qu'une délégation autorise sans confirmation (SEC-14). */
export type DelegatedWrite = string;

export interface Delegation {
  readonly id: string;
  readonly agentId: string;
  /**
   * Boards couverts. Convention (besoin Tamis) : le premier est celui de la liste
   * surveillée ; les suivants ne servent qu'au routage V3 (métadonnées seulement).
   */
  readonly boardIds: readonly number[];
  readonly listId?: number;
  /** Outils que l'agent peut utiliser sous cette délégation. */
  readonly tools: readonly string[];
  /** Écritures autorisées sans confirmation ; par défaut aucune. */
  readonly allowedWrites: readonly DelegatedWrite[];
  /** (besoin Tamis) Date de création ISO 8601, si Orqea la transmet. */
  readonly createdAt?: string;
  /** (besoin Tamis) Réglages propres à l'agent, cochés dans l'écran de délégation. */
  readonly options?: Readonly<Record<string, string | number | boolean>>;
}

export interface UserIdentity {
  readonly id: number;
  readonly name: string;
  readonly locale?: string;
}

export interface UserContext {
  readonly user: UserIdentity;
  /** Jeton opaque : le modèle ne le voit jamais. */
  readonly pod: PodToken;
  /** Présente pour les déclencheurs différés (`event`, `schedule`). */
  readonly delegation?: Delegation;
  /** Identifiant de corrélation des journaux. */
  readonly correlationId: string;
}

function figer<T>(valeur: T): T {
  if (valeur !== null && typeof valeur === "object" && !(valeur instanceof PodToken)) {
    for (const cle of Object.keys(valeur as object)) {
      figer((valeur as Record<string, unknown>)[cle]);
    }
    Object.freeze(valeur);
  }
  return valeur;
}

/** Réservé à la passerelle : l'identité vient du jeton vérifié (`GET /api/me`). */
export function createUserContext(input: {
  user: UserIdentity;
  pod: PodToken;
  delegation?: Delegation;
  correlationId: string;
}): UserContext {
  const copie: UserContext = {
    user: { ...input.user },
    pod: input.pod,
    correlationId: input.correlationId,
    ...(input.delegation
      ? {
          delegation: {
            ...input.delegation,
            boardIds: [...input.delegation.boardIds],
            tools: [...input.delegation.tools],
            allowedWrites: [...input.delegation.allowedWrites],
            ...(input.delegation.options ? { options: { ...input.delegation.options } } : {}),
          },
        }
      : {}),
  };
  return figer(copie);
}

// ---------------------------------------------------------------------------
// Client API Orqea : seul accès aux données (SEC-02, SEC-03, SEC-05)
// ---------------------------------------------------------------------------

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Erreurs normalisées. Une ressource hors des droits donne `not_found`, jamais
 * `forbidden` (SEC-05) ; un jeton ou une délégation révoqués donnent `unauthorized`.
 */
export type OrqeaError =
  | "not_found"
  | "unauthorized"
  | "conflict"
  | "invalid"
  | "timeout"
  | "unavailable";

export interface OrqeaRequest {
  readonly method: HttpMethod;
  /** Chemin absolu sous l'hôte d'Orqea, par exemple `/api/mcp/cards/12`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly body?: Readonly<Record<string, unknown>>;
  /** Révision attendue de la ressource (en-tête `If-Match`), pour les écritures. */
  readonly ifMatchRevision?: number;
  /** Délai borné ; le client applique une valeur par défaut. */
  readonly timeoutMs?: number;
}

export type OrqeaResponse<T> =
  | { readonly ok: true; readonly status: number; readonly data: T }
  | { readonly ok: false; readonly status: number; readonly error: OrqeaError };

export interface OrqeaClient {
  request<T = unknown>(ctx: UserContext, req: OrqeaRequest): Promise<OrqeaResponse<T>>;
}

/**
 * Client HTTP minimal, en attendant celui du socle : jeton en `Authorization`,
 * délai borné sur chaque appel, 403 et 404 confondus en `not_found`.
 */
export function createHttpOrqeaClient(options: {
  baseUrl: string;
  fetch?: typeof fetch;
  defaultTimeoutMs?: number;
}): OrqeaClient {
  const faire = options.fetch ?? fetch;
  const delaiParDefaut = options.defaultTimeoutMs ?? 5_000;
  return {
    async request<T>(ctx: UserContext, req: OrqeaRequest): Promise<OrqeaResponse<T>> {
      const url = new URL(req.path, options.baseUrl);
      for (const [cle, valeur] of Object.entries(req.query ?? {})) {
        if (valeur !== undefined) url.searchParams.set(cle, String(valeur));
      }
      const entetes: Record<string, string> = {
        authorization: `Bearer ${readPodToken(ctx.pod)}`,
        accept: "application/json",
        "x-correlation-id": ctx.correlationId,
      };
      if (req.body !== undefined) entetes["content-type"] = "application/json";
      if (req.ifMatchRevision !== undefined) entetes["if-match"] = `"${req.ifMatchRevision}"`;
      try {
        const reponse = await faire(url, {
          method: req.method,
          headers: entetes,
          ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
          signal: AbortSignal.timeout(req.timeoutMs ?? delaiParDefaut),
        });
        if (reponse.ok) {
          const texte = await reponse.text();
          return { ok: true, status: reponse.status, data: (texte ? JSON.parse(texte) : null) as T };
        }
        return { ok: false, status: reponse.status, error: erreurDepuisStatut(reponse.status) };
      } catch (erreur) {
        const nom = erreur instanceof Error ? erreur.name : "";
        return {
          ok: false,
          status: 0,
          error: nom === "TimeoutError" || nom === "AbortError" ? "timeout" : "unavailable",
        };
      }
    },
  };
}

export function erreurDepuisStatut(status: number): OrqeaError {
  if (status === 401) return "unauthorized";
  if (status === 403 || status === 404) return "not_found";
  if (status === 409 || status === 412) return "conflict";
  if (status === 400 || status === 422) return "invalid";
  if (status === 408 || status === 504) return "timeout";
  return "unavailable";
}

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------

/**
 * Niveau d'un outil. `delegated` (besoin Tamis) : écriture exécutée par le Pod sans
 * clic, uniquement sous une délégation qui l'autorise (SEC-14). Seul `apply_triage`
 * l'utilise dans tout le Pod.
 */
export type ToolLevel = "read" | "propose" | "delegated";

export type JsonSchema = { readonly [key: string]: unknown };

export type ToolErrorCode =
  | "not_found"
  | "invalid_arguments"
  | "not_allowed"
  | "unauthorized"
  | "conflict"
  | "unavailable";

export type ToolResult<T = unknown> = Result<T, ToolErrorCode>;

export interface ToolEnv {
  readonly ctx: UserContext;
  readonly orqea: OrqeaClient;
  readonly signal?: AbortSignal;
}

export interface ToolDeclaration<R = unknown> {
  readonly name: string;
  /** Description vue par le modèle. */
  readonly description: string;
  /** Schéma JSON des arguments ; jamais d'identifiant d'utilisateur ni de jeton. */
  readonly schema: JsonSchema;
  readonly level: ToolLevel;
  /** Les arguments viennent du modèle : non fiables, revalidés par le handler. */
  readonly handler: (args: unknown, env: ToolEnv) => Promise<ToolResult<R>>;
}

/** Outils que le Pod n'enregistre jamais (SEC-04). */
export const FORBIDDEN_TOOL_NAMES: readonly string[] = Object.freeze(["orqea_api"]);

/**
 * Garde commune avant tout appel d'outil : sous délégation, l'outil doit y figurer ;
 * un outil `delegated` exige une délégation qui autorise au moins une écriture.
 */
export function checkToolAccess(
  tool: Pick<ToolDeclaration, "name" | "level">,
  ctx: UserContext,
): Result<true, "not_allowed"> {
  if (FORBIDDEN_TOOL_NAMES.includes(tool.name)) {
    return fail("not_allowed", `Outil interdit : ${tool.name}`);
  }
  const delegation = ctx.delegation;
  if (tool.level === "delegated") {
    if (!delegation) return fail("not_allowed", "Écriture déléguée sans délégation");
    if (delegation.allowedWrites.length === 0) {
      return fail("not_allowed", "La délégation n'autorise aucune écriture");
    }
  }
  if (delegation && !delegation.tools.includes(tool.name)) {
    return fail("not_allowed", `Outil non délégué : ${tool.name}`);
  }
  return ok(true);
}

// ---------------------------------------------------------------------------
// Propositions (packages/proposals) : l'appel exact, exécuté par le front
// ---------------------------------------------------------------------------

export interface ApiCall {
  readonly method: Exclude<HttpMethod, "GET">;
  /** Chemin sous l'hôte d'Orqea, appelé par le front avec la session de l'utilisateur. */
  readonly path: string;
  readonly body?: Readonly<Record<string, unknown>>;
}

/**
 * Une proposition = les appels exacts qu'enverra le front sur « Accepter ».
 * Le Pod ne les exécute jamais (hors `apply_triage`, sous délégation).
 */
export interface Proposal {
  readonly id: string;
  readonly agentId: string;
  /** Catégorie libre propre à l'agent (`etiquettes`, `fusion`…). */
  readonly kind: string;
  /** Libellé affiché, construit par le code (jamais par le modèle). */
  readonly summary: string;
  readonly calls: readonly ApiCall[];
}

export function createProposal(input: Proposal): Proposal {
  if (input.calls.length === 0) throw new Error("Proposition vide");
  for (const appel of input.calls) {
    if (!appel.path.startsWith("/api/")) throw new Error(`Chemin hors API : ${appel.path}`);
  }
  return figer({
    ...input,
    calls: input.calls.map((appel) => ({ ...appel, ...(appel.body ? { body: { ...appel.body } } : {}) })),
  });
}

// ---------------------------------------------------------------------------
// Modèle : résolu par le socle (`model: "auto"` → clé de l'utilisateur, sinon Orqea Auto)
// ---------------------------------------------------------------------------

export type ModelContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_call"; readonly id: string; readonly name: string; readonly input: unknown }
  | {
      readonly type: "tool_result";
      readonly callId: string;
      readonly content: string;
      readonly isError?: boolean;
    };

export interface ModelMessage {
  readonly role: "user" | "assistant";
  readonly content: readonly ModelContentBlock[];
}

export interface ModelToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

export interface ModelRequest {
  readonly system: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ModelToolDefinition[];
  readonly maxTokens: number;
}

export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ModelResponse {
  readonly content: readonly ModelContentBlock[];
  readonly stop: "end" | "tool_call" | "max_tokens" | "refusal";
  readonly usage: ModelUsage;
}

export interface ModelClient {
  /** Nom du modèle résolu, pour les journaux et les evals. */
  readonly id: string;
  complete(request: ModelRequest, signal?: AbortSignal): Promise<ModelResponse>;
}

/** (besoin Tamis) Recommandation de modèle : jamais imposée (cahier commun). */
export type ModelRecommendation = "light" | "standard" | "reasoning";

// ---------------------------------------------------------------------------
// Services du socle : quota IA, notifications, journaux, horloge
// ---------------------------------------------------------------------------

/** Quota IA du plan (`requireAiExecution`), décompté sur l'utilisateur du contexte. */
export interface AiQuota {
  check(ctx: UserContext): Promise<Result<true, "quota_exhausted">>;
  consume(ctx: UserContext, usage: ModelUsage): Promise<void>;
}

export interface Notification {
  readonly kind: "summary" | "alert";
  readonly title: string;
  /** Texte brut. */
  readonly body: string;
  /** Ouvre aussi un incident Vigie (cahier commun : alerte quand un agent épuise son quota). */
  readonly incident?: boolean;
}

/** Notifie l'utilisateur du contexte, et lui seul. */
export interface Notifier {
  notify(ctx: UserContext, notification: Notification): Promise<void>;
}

export type LogValue = string | number | boolean | null;

/** Jamais de jeton, de clé ni de contenu de carte : des identifiants et des comptes. */
export interface LogEntry {
  readonly level: "debug" | "info" | "warn" | "error";
  readonly event: string;
  readonly agentId: string;
  readonly userId?: number;
  readonly correlationId?: string;
  readonly tool?: string;
  readonly durationMs?: number;
  readonly outcome?: string;
  readonly data?: Readonly<Record<string, LogValue>>;
}

export interface Logger {
  log(entry: LogEntry): void;
}

export interface Clock {
  now(): Date;
}

// ---------------------------------------------------------------------------
// Déclencheurs
// ---------------------------------------------------------------------------

export type Trigger = "chat" | "schedule" | "event";

export interface EventActor {
  readonly type: "user" | "agent" | "system";
  readonly userId?: number;
  readonly agentId?: string;
  /** Chaîne causale : agents à l'origine de l'action, propagée par les règles (#407). */
  readonly via?: readonly string[];
}

/** (besoin Tamis) Charge utile typée du déclencheur `event`. */
export interface AgentEvent {
  readonly type: string;
  readonly boardId: number;
  readonly listId: number;
  readonly cardId: number;
  readonly revision: number;
  readonly actor: EventActor;
  readonly source: string;
  /** Identifiant de l'événement dans `relais_outbox`, si fourni. */
  readonly id?: string;
  readonly occurredAt?: string;
}

/** Services fournis par le socle à l'exécution d'un agent. */
export interface AgentRuntime {
  readonly orqea: OrqeaClient;
  /** Modèle résolu pour l'utilisateur du contexte (`resolveAiSource`). */
  resolveModel(ctx: UserContext): Promise<Result<ModelClient, "unavailable">>;
  readonly quota: AiQuota;
  readonly notifier: Notifier;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly environment: "test" | "development" | "production";
}

export interface RunOutcome {
  readonly status: string;
  readonly reason?: string;
}

// ---------------------------------------------------------------------------
// Routes propres à un agent (besoin Tamis : point d'extension de la passerelle)
// ---------------------------------------------------------------------------

export interface AgentRouteRequest {
  /** Contexte de l'utilisateur connecté (jeton `pod` interactif). */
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
  /** Relatif à `/agents/:agentId`, par exemple `/cartes/:cardId/suggestions`. */
  readonly path: string;
  readonly handler: (request: AgentRouteRequest) => Promise<AgentRouteResponse>;
}

/** Ce qu'un agent branche sur la passerelle, une fois instancié avec le runtime. */
export interface AgentHooks {
  readonly onEvent?: (ctx: UserContext, event: unknown) => Promise<RunOutcome>;
  readonly onSchedule?: (ctx: UserContext) => Promise<RunOutcome>;
  readonly routes?: readonly AgentRoute[];
  /** (besoin Tamis) Effacement des données d'un compte (`DELETE /users/:id/data`). */
  readonly eraseUserData?: (userId: number) => Promise<void>;
  /** (besoin Tamis) Purge de conservation (90 jours), appelée chaque jour par le socle. */
  readonly purge?: (before: Date) => Promise<number>;
}

// ---------------------------------------------------------------------------
// Déclaration d'un agent
// ---------------------------------------------------------------------------

export interface AgentDefinition {
  readonly id: string;
  readonly name: string;
  /** `auto` : résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). */
  readonly model: "auto" | (string & {});
  readonly recommendedModel?: ModelRecommendation;
  /** Chemin du prompt, relatif au dossier de l'agent. */
  readonly systemPrompt: string;
  readonly tools: readonly string[];
  readonly maxIterations: number;
  readonly triggers: readonly Trigger[];
  /** (besoin Tamis) Instanciation avec les services du socle. */
  readonly create?: (runtime: AgentRuntime) => AgentHooks;
}

const IDENTIFIANT_AGENT = /^[a-z][a-z0-9-]*$/;

export function defineAgent<T extends AgentDefinition>(definition: T): Readonly<T> {
  if (!IDENTIFIANT_AGENT.test(definition.id)) {
    throw new Error(`Identifiant d'agent invalide : ${definition.id}`);
  }
  if (!Number.isInteger(definition.maxIterations) || definition.maxIterations < 1) {
    throw new Error("maxIterations doit être un entier positif");
  }
  if (new Set(definition.tools).size !== definition.tools.length) {
    throw new Error("Outil déclaré deux fois");
  }
  for (const nom of definition.tools) {
    if (FORBIDDEN_TOOL_NAMES.includes(nom)) throw new Error(`Outil interdit : ${nom}`);
  }
  return Object.freeze({
    ...definition,
    tools: Object.freeze([...definition.tools]),
    triggers: Object.freeze([...definition.triggers]),
  });
}
