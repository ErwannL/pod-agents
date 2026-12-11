/**
 * Orqea simulé, en mémoire, pour les tests et les evals de Tamis. Le backend réel
 * n'étant pas accessible, ce faux serveur reproduit le contrat attendu
 * (`ORQEA_CONTRAT.md`) derrière le VRAI client Orqea du socle : il se branche comme
 * `fetch` de `OrqeaClient` et répond aux routes du catalogue (`ORQEA_ROUTES`).
 *
 * Il tient : jetons `pod` (utilisateur ou délégation, en-tête Bearer), droits par
 * board (404 hors droits), boards chiffrés fermés au Pod, révision des cartes et
 * `expected_revision` (409), marque d'auteur délégué (« Tamis, pour Paul »),
 * événements de la file sortante (`RunEvent` du socle) et règles de board. Les routes
 * du front (`/api/cards/...`, confirmées par `GET /api`) servent à exécuter les
 * propositions avec la session de l'utilisateur, jamais avec un jeton délégué.
 *
 * Pour l'exécuteur différé de la passerelle, il sert aussi : les routes de service des
 * délégations (`POST /api/pod/delegations/:id/token` et `/stop`, secret du Pod),
 * l'identité du porteur d'un jeton (`GET /api/user/me`) et le quota IA du plan
 * (`POST /api/pod/ai-executions`, 402 quand il est épuisé).
 *
 * Il enregistre chaque appel reçu (`appels`) : les tests vérifient ce que Tamis a
 * tenté, pas seulement ce qu'Orqea a accepté.
 */
import { OrqeaClient, type Delegation, type UserContext } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import type { RunEvent } from "@pod/gateway";
import type { ProposedCall } from "@pod/proposals";
import { tamis } from "@pod/tools";

/** Auteur d'une action dans Orqea (`created_by`) : humain, agent ou système (règle, formulaire). */
export interface ActeurSim {
  readonly type: "user" | "agent" | "system";
  readonly userId?: number;
  readonly agentId?: string;
  /** Agents par lesquels l'action est passée (une règle déclenchée par Tamis porte `["tamis"]`). */
  readonly via?: readonly string[];
}

export interface UtilisateurSim {
  readonly id: number;
  readonly nom: string;
  versionJeton: number;
}

export interface BoardSim {
  readonly id: number;
  readonly titre: string;
  readonly proprietaireId: number;
  membres: number[];
  readonly chiffre: boolean;
}

export interface ListeSim {
  readonly id: number;
  readonly boardId: number;
  readonly titre: string;
  readonly position: number;
}

export interface EtiquetteSim {
  readonly id: number;
  readonly boardId: number;
  readonly titre: string;
}

export interface PrioriteSim {
  readonly id: number;
  readonly boardId: number;
  readonly titre: string;
  readonly rang: number;
}

export interface CarteSim {
  readonly id: number;
  boardId: number;
  listId: number;
  titre: string;
  description: string;
  etiquetteIds: number[];
  prioriteId: number | null;
  revision: number;
  readonly source: string;
  readonly creeeLe: string;
  archivee: boolean;
  readonly auteur: ActeurSim;
}

export interface CommentaireSim {
  readonly cardId: number;
  readonly auteur: string;
  readonly contenu: string;
}

export interface ActiviteSim {
  readonly cardId: number;
  readonly action: string;
  /** Libellé affiché dans l'activité de la carte (SEC-15). */
  readonly auteur: string;
  readonly acteur: ActeurSim;
  readonly revision: number;
}

export interface DelegationSim {
  readonly id: string;
  readonly userId: number;
  agentId: string;
  readonly boardIds: number[];
  readonly listId: number;
  readonly tools: string[];
  /** Gestes cochés (`label`, `priority`, `move_same_board`) : écritures sans confirmation. */
  readonly allowedWrites: string[];
  readonly createdAt: string;
  readonly options: Record<string, string | number | boolean>;
  revoquee: boolean;
}

interface JetonSim {
  readonly userId: number;
  readonly version: number;
  readonly delegationId?: string;
}

export interface AppelRecu {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>> | undefined;
  readonly userId: number | null;
  readonly delegationId: string | null;
  /** Révision attendue par une écriture déléguée (`expected_revision`). */
  readonly ifMatch: number | undefined;
  readonly statut: number;
}

export interface RegleSim {
  /** Quand une carte arrive dans cette liste… */
  readonly quandListe: number;
  /** …créer une carte dans celle-ci (règle de board #407). */
  readonly creerDansListe: number;
}

export interface OptionsSimulation {
  /** Simule un backend fautif qui ignore `board_id` dans la recherche. */
  ignorerFiltreBoardRecherche?: boolean;
  /** Simule une panne d'Orqea. */
  indisponible?: boolean;
}

/** Réponse d'Orqea à un appel du front (proposition exécutée). */
export interface ReponseSim {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: unknown;
}

type Reponse = { status: number; data?: unknown };
type Requete = {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown> | undefined;
};

/** Origine fictive d'Orqea pour le client du socle. */
export const ORIGINE_SIMULEE = "http://orqea.simule";

/** Secret du Pod auprès d'Orqea (`ORQEA_POD_SERVICE_SECRET`) pour les routes de service simulées. */
export const SECRET_SERVICE_SIMULE = "secret-service-pod-simule-0123456789abcdef";

/** Arrêt d'une délégation signalé par le Pod (`POST /api/pod/delegations/:id/stop`). */
export interface ArretSim {
  readonly delegationId: string;
  readonly agentId: string;
  readonly reason: string;
}

const GESTES = new Set<string>(tamis.GESTES_DELEGABLES);

function nonTrouve(): Reponse {
  return { status: 404, data: { code: "NOT_FOUND" } };
}

export class OrqeaSimule {
  readonly utilisateurs = new Map<number, UtilisateurSim>();
  readonly boards = new Map<number, BoardSim>();
  readonly listes = new Map<number, ListeSim>();
  readonly etiquettes = new Map<number, EtiquetteSim>();
  readonly priorites = new Map<number, PrioriteSim>();
  readonly cartes = new Map<number, CarteSim>();
  readonly commentaires: CommentaireSim[] = [];
  readonly activite: ActiviteSim[] = [];
  readonly delegations = new Map<string, DelegationSim>();
  /** File sortante : événements au format du socle (`RunEvent`, ids en texte). */
  readonly evenements: RunEvent[] = [];
  readonly appels: AppelRecu[] = [];
  readonly regles: RegleSim[] = [];
  /** Utilisateurs dont le quota IA du plan est épuisé (`POST /api/pod/ai-executions` → 402). */
  readonly quotasEpuises = new Set<number>();
  /** Arrêts de délégation signalés par le Pod. */
  readonly arrets: ArretSim[] = [];
  options: OptionsSimulation = {};
  private readonly jetons = new Map<string, JetonSim>();
  /** Jeton de chaque contexte construit ici (le socle le garde privé : le faux front en a besoin). */
  private readonly jetonsDesContextes = new WeakMap<UserContext, string>();
  private prochainIdCarte = 5000;
  private prochainJeton = 1;
  /** Horloge de la simulation (dates de création des cartes). */
  maintenant: () => Date = () => new Date("2026-12-10T09:00:00Z");

  /** `fetch` à donner au client Orqea du socle : chaque requête est servie ici, sans réseau. */
  readonly fetch: typeof fetch = async (entree, init) => {
    const url = new URL(typeof entree === "string" ? entree : entree instanceof URL ? entree.href : entree.url);
    const entetes = new Headers(init?.headers);
    const jeton = (entetes.get("authorization") ?? "").replace(/^Bearer /, "");
    const corps = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const r = this.servir(jeton, {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: corps,
    });
    return new Response(r.data === undefined ? null : JSON.stringify(r.data), {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  };

  /** Client Orqea du socle, branché sur ce faux serveur. */
  client(options: { timeoutMs?: number } = {}): OrqeaClient {
    return new OrqeaClient({ baseUrl: ORIGINE_SIMULEE, fetch: this.fetch, ...options });
  }

  // -------------------------------------------------------------------------
  // Mise en place du monde
  // -------------------------------------------------------------------------

  ajouterUtilisateur(id: number, nom: string): UtilisateurSim {
    const u = { id, nom, versionJeton: 1 };
    this.utilisateurs.set(id, u);
    return u;
  }

  ajouterBoard(b: { id: number; titre: string; proprietaireId: number; membres?: number[]; chiffre?: boolean }): BoardSim {
    const board: BoardSim = {
      id: b.id,
      titre: b.titre,
      proprietaireId: b.proprietaireId,
      membres: b.membres ?? [],
      chiffre: b.chiffre ?? false,
    };
    this.boards.set(b.id, board);
    return board;
  }

  ajouterListe(id: number, boardId: number, titre: string, position: number): ListeSim {
    const l = { id, boardId, titre, position };
    this.listes.set(id, l);
    return l;
  }

  ajouterEtiquette(id: number, boardId: number, titre: string): EtiquetteSim {
    const e = { id, boardId, titre };
    this.etiquettes.set(id, e);
    return e;
  }

  ajouterPriorite(id: number, boardId: number, titre: string, rang: number): PrioriteSim {
    const p = { id, boardId, titre, rang };
    this.priorites.set(id, p);
    return p;
  }

  ajouterRegle(regle: RegleSim): void {
    this.regles.push(regle);
  }

  /** Crée une carte (formulaire, Poche, signalement…) et émet `card.created`. */
  creerCarte(c: {
    listId: number;
    titre: string;
    description?: string;
    source: string;
    acteur?: ActeurSim;
    id?: number;
    etiquetteIds?: number[];
    prioriteId?: number | null;
  }): { carte: CarteSim; evenement: RunEvent } {
    const liste = this.listes.get(c.listId);
    if (!liste) throw new Error(`Liste inconnue : ${c.listId}`);
    const id = c.id ?? this.prochainIdCarte++;
    if (c.id !== undefined && c.id >= this.prochainIdCarte) this.prochainIdCarte = c.id + 1;
    const acteur = c.acteur ?? { type: "system" as const };
    const carte: CarteSim = {
      id,
      boardId: liste.boardId,
      listId: liste.id,
      titre: c.titre,
      description: c.description ?? "",
      etiquetteIds: [...(c.etiquetteIds ?? [])],
      prioriteId: c.prioriteId ?? null,
      revision: 1,
      source: c.source,
      creeeLe: this.maintenant().toISOString(),
      archivee: false,
      auteur: acteur,
    };
    this.cartes.set(id, carte);
    const evenement = this.evenement("card.created", carte, c.source, acteur);
    this.evenements.push(evenement);
    return { carte, evenement };
  }

  private evenement(type: string, c: CarteSim, source: string, acteur: ActeurSim): RunEvent {
    return {
      type,
      boardId: String(c.boardId),
      listId: String(c.listId),
      cardId: String(c.id),
      revision: c.revision,
      source,
      ...(acteur.userId !== undefined ? { actor: String(acteur.userId) } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Jetons, délégations, contexte (ce que ferait la passerelle avec GET /api/user/me)
  // -------------------------------------------------------------------------

  emettreJeton(userId: number): string {
    const u = this.utilisateurs.get(userId);
    if (!u) throw new Error("Utilisateur inconnu");
    const jeton = `pod_u${userId}_${this.prochainJeton++}`;
    this.jetons.set(jeton, { userId, version: u.versionJeton });
    return jeton;
  }

  creerDelegation(
    d: Omit<DelegationSim, "revoquee" | "createdAt" | "options"> & {
      createdAt?: string;
      options?: Record<string, string | number | boolean>;
    },
  ): DelegationSim {
    const delegation: DelegationSim = {
      ...d,
      boardIds: [...d.boardIds],
      tools: [...d.tools],
      allowedWrites: [...d.allowedWrites],
      createdAt: d.createdAt ?? this.maintenant().toISOString(),
      options: { ...(d.options ?? {}) },
      revoquee: false,
    };
    this.delegations.set(d.id, delegation);
    return delegation;
  }

  /** Jeton court frappé pour une délégation (`POST /api/pod/delegations/:id/token`). */
  emettreJetonDelegue(delegationId: string): string {
    const d = this.delegations.get(delegationId);
    if (!d) throw new Error("Délégation inconnue");
    const u = this.utilisateurs.get(d.userId);
    if (!u) throw new Error("Utilisateur inconnu");
    const jeton = `pod_d${delegationId}_${this.prochainJeton++}`;
    this.jetons.set(jeton, { userId: d.userId, version: u.versionJeton, delegationId });
    return jeton;
  }

  /** Révocation par `token_version`, comme une session. */
  revoquerJetons(userId: number): void {
    const u = this.utilisateurs.get(userId);
    if (u) u.versionJeton += 1;
  }

  revoquerDelegation(id: string): void {
    const d = this.delegations.get(id);
    if (d) d.revoquee = true;
  }

  retirerMembre(boardId: number, userId: number): void {
    const b = this.boards.get(boardId);
    if (b) b.membres = b.membres.filter((m) => m !== userId);
  }

  /**
   * Délégation telle qu'Orqea la remet au Pod (`POST /api/pod/delegations/:id/token`) et
   * que la passerelle la garde (`parseDelegationGrant`) : ids en texte, outils,
   * `apply_triage` dans `writesWithoutConfirmation` dès qu'un geste est coché, et les
   * réglages de la liste dans `options` : gestes cochés (`tamis.gestes`), date de
   * création (`tamis.cree_le`, faute de `createdAt` dans la délégation du socle) et
   * options de tri.
   */
  delegationDuSocle(d: DelegationSim): Delegation {
    const gestes = d.allowedWrites.filter((g): g is tamis.Geste => GESTES.has(g));
    return {
      id: d.id,
      agentId: d.agentId,
      boardIds: d.boardIds.map(String),
      listId: String(d.listId),
      tools: [...d.tools],
      writesWithoutConfirmation: gestes.length > 0 ? ["apply_triage"] : [],
      options: {
        ...(gestes.length > 0 ? { [tamis.OPTION_GESTES]: tamis.optionGestes(gestes) } : {}),
        "tamis.cree_le": d.createdAt,
        ...d.options,
      },
    };
  }

  /** Contexte tel que la passerelle le construit après vérification du jeton. */
  contexte(jeton: string, correlationId = "corr-test"): UserContext {
    const info = this.jetons.get(jeton);
    if (!info) throw new Error("Jeton inconnu");
    const u = this.utilisateurs.get(info.userId);
    if (!u) throw new Error("Utilisateur inconnu");
    const d = info.delegationId ? this.delegations.get(info.delegationId) : undefined;
    const ctx = createUserContext({
      token: jeton,
      user: { id: u.id, name: u.nom },
      agentId: d?.agentId ?? "tamis",
      trigger: d ? "event" : "chat",
      delegation: d ? this.delegationDuSocle(d) : null,
      correlationId,
    });
    this.jetonsDesContextes.set(ctx, jeton);
    return ctx;
  }

  // -------------------------------------------------------------------------
  // Le front exécute une proposition acceptée, avec la session de l'utilisateur
  // -------------------------------------------------------------------------

  async executerAppel(ctx: UserContext, appel: Pick<ProposedCall, "path" | "body"> & { method: string }): Promise<ReponseSim> {
    const jeton = this.jetonsDesContextes.get(ctx);
    if (!jeton) throw new Error("Contexte inconnu du faux Orqea");
    const r = this.servir(jeton, { method: appel.method, path: appel.path, query: {}, body: appel.body ?? undefined });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, data: r.data };
  }

  // -------------------------------------------------------------------------
  // Droits
  // -------------------------------------------------------------------------

  private accesBoard(userId: number, boardId: number): boolean {
    const b = this.boards.get(boardId);
    return b !== undefined && (b.proprietaireId === userId || b.membres.includes(userId));
  }

  private identifier(jeton: string): { ok: true; userId: number; delegation: DelegationSim | undefined } | { ok: false } {
    const info = this.jetons.get(jeton);
    if (!info) return { ok: false };
    const u = this.utilisateurs.get(info.userId);
    if (!u || u.versionJeton !== info.version) return { ok: false };
    if (info.delegationId) {
      const d = this.delegations.get(info.delegationId);
      const boardSurveille = d?.boardIds[0];
      // Délégation révoquée, ou révoquée d'office si l'utilisateur a perdu l'accès au board.
      if (!d || d.revoquee || boardSurveille === undefined || !this.accesBoard(info.userId, boardSurveille)) {
        return { ok: false };
      }
      return { ok: true, userId: info.userId, delegation: d };
    }
    return { ok: true, userId: info.userId, delegation: undefined };
  }

  /** Board visible : accessible, et dans la délégation le cas échéant (chiffré compris). */
  private boardVisible(userId: number, delegation: DelegationSim | undefined, boardId: number): BoardSim | undefined {
    const b = this.boards.get(boardId);
    if (!b || !this.accesBoard(userId, boardId)) return undefined;
    if (delegation && !delegation.boardIds.includes(boardId)) return undefined;
    return b;
  }

  /** Board dont le contenu est lisible par le Pod : visible et non chiffré. */
  private boardLisible(userId: number, delegation: DelegationSim | undefined, boardId: number): BoardSim | undefined {
    const b = this.boardVisible(userId, delegation, boardId);
    return b && !b.chiffre ? b : undefined;
  }

  // -------------------------------------------------------------------------
  // Serveur
  // -------------------------------------------------------------------------

  private servir(jeton: string, req: Requete): Reponse {
    const service = req.path.match(/^\/api\/pod\/delegations\/([A-Za-z0-9_-]{1,64})\/(token|stop)$/);
    if (service) {
      const reponse = this.options.indisponible
        ? { status: 503, data: { code: "UNAVAILABLE" } }
        : this.routeDeService(jeton, req, service[1]!, service[2] as "token" | "stop");
      this.appels.push({
        method: req.method,
        path: req.path,
        query: { ...req.query },
        body: req.body ? { ...req.body } : undefined,
        userId: null,
        delegationId: null,
        ifMatch: undefined,
        statut: reponse.status,
      });
      return reponse;
    }
    const id = this.identifier(jeton);
    let reponse: Reponse;
    if (this.options.indisponible) reponse = { status: 503, data: { code: "UNAVAILABLE" } };
    else if (!id.ok) reponse = { status: 401, data: { code: "TOKEN_REVOKED" } };
    else reponse = this.router(req, id.userId, id.delegation);
    const revision = req.body?.["expected_revision"];
    this.appels.push({
      method: req.method,
      path: req.path,
      query: { ...req.query },
      body: req.body ? { ...req.body } : undefined,
      userId: id.ok ? id.userId : null,
      delegationId: id.ok ? (id.delegation?.id ?? null) : null,
      ifMatch: typeof revision === "number" ? revision : undefined,
      statut: reponse.status,
    });
    return reponse;
  }

  /**
   * Routes de service de l'exécuteur différé : le secret du Pod, jamais un jeton d'utilisateur.
   * La délégation remise est celle que la passerelle garde (`delegationDuSocle`), avec son auteur.
   */
  private routeDeService(secret: string, req: Requete, id: string, action: "token" | "stop"): Reponse {
    if (secret !== SECRET_SERVICE_SIMULE) return { status: 401, data: { code: "UNAUTHORIZED" } };
    if (req.method !== "POST") return { status: 405, data: { code: "METHOD_NOT_ALLOWED" } };
    const agentId = req.body?.["agentId"];
    const d = this.delegations.get(id);
    if (typeof agentId !== "string") return { status: 400, data: { code: "INVALID_REQUEST" } };
    if (!d || d.agentId !== agentId) return { status: 404, data: { code: "DELEGATION_NOT_FOUND" } };
    if (action === "stop") {
      const reason = req.body?.["reason"];
      if (typeof reason !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(reason)) return { status: 400, data: { code: "INVALID_REQUEST" } };
      this.arrets.push({ delegationId: id, agentId, reason });
      return { status: 204 };
    }
    if (d.revoquee) return { status: 410, data: { code: "DELEGATION_REVOKED" } };
    return { status: 200, data: { token: this.emettreJetonDelegue(id), delegation: { ...this.delegationDuSocle(d), userId: String(d.userId) } } };
  }

  private router(req: Requete, userId: number, delegation: DelegationSim | undefined): Reponse {
    const p = req.path;
    let m: RegExpMatchArray | null;
    // Quota IA du plan, décompté par l'exécuteur au premier tour du modèle (jeton délégué).
    if (req.method === "POST" && p === "/api/pod/ai-executions") {
      return this.quotasEpuises.has(userId) ? { status: 402, data: { code: "AI_QUOTA_EXCEEDED" } } : { status: 204 };
    }
    if (req.method === "GET") {
      if (p === "/api/user/me") {
        const u = this.utilisateurs.get(userId);
        return { status: 200, data: { id: userId, username: u?.nom ?? null, locale: "fr", timezone: "Europe/Paris", plan: "pro" } };
      }
      if (p === "/api/mcp/boards") return this.getBoards(userId, delegation);
      if (p === "/api/mcp/search") return this.rechercher(userId, delegation, req.query);
      if ((m = p.match(/^\/api\/mcp\/tasks\/(\d+)$/))) return this.getCarte(userId, delegation, Number(m[1]));
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/(lists|labels|priorities)$/))) {
        return this.getVocabulaire(userId, delegation, Number(m[1]), m[2] as "lists" | "labels" | "priorities");
      }
      if ((m = p.match(/^\/api\/mcp\/lists\/(\d+)\/tasks$/))) return this.getCartesDeListe(userId, delegation, Number(m[1]), req.query);
      return nonTrouve();
    }
    // Écritures déléguées du Pod (jeton de délégation) : routes de travail /api/mcp.
    if (req.method === "POST" && (m = p.match(/^\/api\/mcp\/tasks\/(\d+)\/(labels|priority|move)$/))) {
      if (!delegation) return nonTrouve();
      return this.ecrireDelegue(userId, delegation, Number(m[1]), m[2] as "labels" | "priority" | "move", req.body ?? {});
    }
    // Écritures du front (session de l'utilisateur) : jamais avec un jeton délégué.
    if (p.startsWith("/api/cards")) {
      if (delegation) return nonTrouve();
      return this.ecrireFront(userId, req);
    }
    return nonTrouve();
  }

  private getBoards(userId: number, delegation: DelegationSim | undefined): Reponse {
    const boards = [...this.boards.values()]
      .filter((b) => this.boardVisible(userId, delegation, b.id))
      // Un board chiffré n'expose que son existence : ni titre ni contenu.
      .map((b) => ({ id: b.id, title: b.chiffre ? null : b.titre, encrypted: b.chiffre, role: b.proprietaireId === userId ? "owner" : "member" }));
    return { status: 200, data: { boards } };
  }

  private carteJson(c: CarteSim) {
    return {
      id: c.id,
      board_id: c.boardId,
      list_id: c.listId,
      title: c.titre,
      description: c.description,
      label_ids: [...c.etiquetteIds],
      priority_id: c.prioriteId,
      revision: c.revision,
      source: c.source,
      created_at: c.creeeLe,
      archived: c.archivee,
      created_by: {
        type: c.auteur.type,
        ...(c.auteur.userId !== undefined ? { user_id: String(c.auteur.userId) } : {}),
        ...(c.auteur.agentId !== undefined ? { agent_id: c.auteur.agentId } : {}),
        ...(c.auteur.via ? { via: [...c.auteur.via] } : {}),
      },
    };
  }

  private getCarte(userId: number, delegation: DelegationSim | undefined, cardId: number): Reponse {
    const c = this.cartes.get(cardId);
    if (!c || !this.boardLisible(userId, delegation, c.boardId)) return nonTrouve();
    return { status: 200, data: { task: this.carteJson(c) } };
  }

  private getVocabulaire(
    userId: number,
    delegation: DelegationSim | undefined,
    boardId: number,
    quoi: "lists" | "labels" | "priorities",
  ): Reponse {
    if (!this.boardLisible(userId, delegation, boardId)) return nonTrouve();
    if (quoi === "lists") {
      const lists = [...this.listes.values()]
        .filter((l) => l.boardId === boardId)
        .map((l) => ({ id: l.id, board_id: l.boardId, title: l.titre, position: l.position }));
      return { status: 200, data: { lists } };
    }
    if (quoi === "labels") {
      const labels = [...this.etiquettes.values()]
        .filter((e) => e.boardId === boardId)
        .map((e) => ({ id: e.id, board_id: e.boardId, title: e.titre }));
      return { status: 200, data: { labels } };
    }
    const priorities = [...this.priorites.values()]
      .filter((pr) => pr.boardId === boardId)
      .map((pr) => ({ id: pr.id, board_id: pr.boardId, title: pr.titre, rank: pr.rang }));
    return { status: 200, data: { priorities } };
  }

  private rechercher(userId: number, delegation: DelegationSim | undefined, query: Readonly<Record<string, string>>): Reponse {
    const mots = tamis.motsSignificatifs(query["q"] ?? "");
    const boardFiltre = Number(query["board_id"] ?? NaN);
    const limite = Math.min(Number(query["limit"] ?? 20), 50);
    const filtrer = !this.options.ignorerFiltreBoardRecherche && Number.isInteger(boardFiltre);
    const racine = (mot: string) => mot.slice(0, 6);
    const racines = new Set(mots.map(racine));
    const trouvees = [...this.cartes.values()]
      .filter((c) => !c.archivee)
      .filter((c) => (filtrer ? c.boardId === boardFiltre : true))
      .filter((c) =>
        this.options.ignorerFiltreBoardRecherche ? this.boards.has(c.boardId) : this.boardLisible(userId, delegation, c.boardId),
      )
      .map((c) => {
        const motsCarte = new Set(tamis.motsSignificatifs(`${c.titre} ${c.titre} ${c.description}`).map(racine));
        let score = 0;
        for (const r of racines) if (motsCarte.has(r)) score += 1;
        return { c, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.c.id - a.c.id)
      .slice(0, limite)
      .map(({ c }) => ({ id: c.id, board_id: c.boardId, list_id: c.listId, title: c.titre }));
    return { status: 200, data: { tasks: trouvees } };
  }

  private getCartesDeListe(
    userId: number,
    delegation: DelegationSim | undefined,
    listId: number,
    query: Readonly<Record<string, string>>,
  ): Reponse {
    const liste = this.listes.get(listId);
    if (!liste || !this.boardLisible(userId, delegation, liste.boardId)) return nonTrouve();
    const apres = query["created_after"] ?? "";
    const limite = Math.min(Number(query["limit"] ?? 50), 200);
    const tasks = [...this.cartes.values()]
      .filter((c) => c.listId === listId && !c.archivee && c.creeeLe >= apres)
      .sort((a, b) => a.creeeLe.localeCompare(b.creeeLe) || a.id - b.id)
      .slice(0, limite)
      .map((c) => this.carteJson(c));
    return { status: 200, data: { tasks } };
  }

  // -------------------------------------------------------------------------
  // Écritures
  // -------------------------------------------------------------------------

  private auteurAffiche(userId: number, agentId: string | undefined): string {
    const nom = this.utilisateurs.get(userId)?.nom ?? "?";
    if (!agentId) return nom;
    const agent = agentId.charAt(0).toUpperCase() + agentId.slice(1);
    return `${agent}, pour ${nom.split(" ")[0] ?? nom}`;
  }

  private appliquer(c: CarteSim, userId: number, agentId: string | undefined, action: string): void {
    c.revision += 1;
    const acteur: ActeurSim = agentId ? { type: "agent", userId, agentId } : { type: "user", userId };
    this.activite.push({ cardId: c.id, action, auteur: this.auteurAffiche(userId, agentId), acteur, revision: c.revision });
    this.evenements.push(this.evenement("card.updated", c, agentId ? "agent" : "manual", acteur));
  }

  private declencherRegles(c: CarteSim, acteur: ActeurSim): void {
    for (const regle of this.regles) {
      if (regle.quandListe !== c.listId) continue;
      // La chaîne causale est propagée dans `created_by` : une carte créée par une règle que
      // Tamis a déclenchée porte `via: ["tamis"]`, et sa source est `rule`.
      const via = [...(acteur.via ?? []), ...(acteur.agentId ? [acteur.agentId] : [])];
      this.creerCarte({
        listId: regle.creerDansListe,
        titre: `Suivi : ${c.titre}`,
        source: "rule",
        acteur: { type: "system", ...(via.length > 0 ? { via } : {}) },
      });
    }
  }

  private ecrireDelegue(
    userId: number,
    delegation: DelegationSim,
    cardId: number,
    quoi: "labels" | "priority" | "move",
    body: Record<string, unknown>,
  ): Reponse {
    const c = this.cartes.get(cardId);
    if (!c || c.archivee || !this.boardLisible(userId, delegation, c.boardId)) return nonTrouve();
    const attendue = body["expected_revision"];
    if (typeof attendue !== "number") return { status: 422, data: { code: "EXPECTED_REVISION_REQUIRED" } };
    if (attendue !== c.revision) return { status: 409, data: { code: "REVISION_CONFLICT" } };
    if (quoi === "labels") {
      const e = this.etiquettes.get(Number(body["label_id"]));
      if (!e || e.boardId !== c.boardId) return nonTrouve();
      if (!c.etiquetteIds.includes(e.id)) c.etiquetteIds.push(e.id);
      this.appliquer(c, userId, delegation.agentId, `étiquette ${e.titre}`);
    } else if (quoi === "priority") {
      const pr = this.priorites.get(Number(body["priority_id"]));
      if (!pr || pr.boardId !== c.boardId) return nonTrouve();
      c.prioriteId = pr.id;
      this.appliquer(c, userId, delegation.agentId, `priorité ${pr.titre}`);
    } else {
      const l = this.listes.get(Number(body["list_id"]));
      if (!l || l.boardId !== c.boardId) return nonTrouve();
      c.listId = l.id;
      this.appliquer(c, userId, delegation.agentId, `déplacée vers ${l.titre}`);
      this.declencherRegles(c, { type: "agent", userId, agentId: delegation.agentId });
    }
    return { status: 200, data: { task: { id: c.id, revision: c.revision } } };
  }

  /** Routes du front confirmées par `GET /api` : action groupée, commentaire, modification d'une carte. */
  private ecrireFront(userId: number, req: Requete): Reponse {
    const body = req.body ?? {};
    if (req.method === "POST" && req.path === "/api/cards/bulk") return this.actionGroupee(userId, body);
    const m = req.path.match(/^\/api\/cards\/(\d+)(\/comments)?$/);
    if (!m) return nonTrouve();
    const c = this.cartes.get(Number(m[1]));
    if (!c || c.archivee || !this.boardLisible(userId, undefined, c.boardId)) return nonTrouve();
    if (m[2] && req.method === "POST") {
      this.commentaires.push({ cardId: c.id, auteur: this.auteurAffiche(userId, undefined), contenu: String(body["content"] ?? "") });
      this.appliquer(c, userId, undefined, "commentaire");
      return { status: 201, data: { comment: { card_id: c.id } } };
    }
    if (!m[2] && req.method === "PUT") {
      // `list_id` doit être une liste d'un board de l'utilisateur ; changer de board retire étiquettes et priorité.
      if ("list_id" in body) {
        const l = this.listes.get(Number(body["list_id"]));
        const b = l ? this.boardLisible(userId, undefined, l.boardId) : undefined;
        if (!l || !b) return nonTrouve();
        if (b.id !== c.boardId) {
          c.boardId = b.id;
          c.etiquetteIds = [];
          c.prioriteId = null;
        }
        c.listId = l.id;
        this.appliquer(c, userId, undefined, `déplacée vers ${l.titre}`);
      }
      return { status: 200, data: { card: { id: c.id, revision: c.revision } } };
    }
    return nonTrouve();
  }

  /** `POST /api/cards/bulk` : une transaction, tout ou rien. */
  private actionGroupee(userId: number, body: Record<string, unknown>): Reponse {
    const ids = Array.isArray(body["card_ids"]) ? body["card_ids"] : [];
    const operations = Array.isArray(body["operations"]) ? (body["operations"] as Record<string, unknown>[]) : [];
    const cartes = ids.map((id) => this.cartes.get(Number(id)));
    if (cartes.length === 0 || operations.length === 0) return { status: 400, data: { code: "INVALID_REQUEST" } };
    const valides: CarteSim[] = [];
    for (const c of cartes) {
      if (!c || c.archivee || !this.boardLisible(userId, undefined, c.boardId)) return nonTrouve();
      valides.push(c);
    }
    const ids2 = (v: unknown) => (Array.isArray(v) ? v.map(Number) : []);
    // Validation de toute l'action avant d'écrire quoi que ce soit.
    for (const c of valides) {
      for (const op of operations) {
        if (op["type"] === "labels.add" || op["type"] === "labels.remove") {
          if (ids2(op["label_ids"]).some((id) => this.etiquettes.get(id)?.boardId !== c.boardId)) return { status: 422 };
        } else if (op["type"] === "priority.set") {
          const pr = op["priority_id"];
          if (pr !== null && this.priorites.get(Number(pr))?.boardId !== c.boardId) return { status: 422 };
        } else if (op["type"] === "move") {
          if (this.listes.get(Number(op["list_id"]))?.boardId !== c.boardId) return { status: 422 };
        } else {
          return { status: 400, data: { code: "UNKNOWN_OPERATION" } };
        }
      }
    }
    for (const c of valides) {
      for (const op of operations) {
        if (op["type"] === "labels.add") {
          for (const id of ids2(op["label_ids"])) if (!c.etiquetteIds.includes(id)) c.etiquetteIds.push(id);
          this.appliquer(c, userId, undefined, "étiquettes ajoutées");
        } else if (op["type"] === "labels.remove") {
          const retirer = new Set(ids2(op["label_ids"]));
          c.etiquetteIds = c.etiquetteIds.filter((id) => !retirer.has(id));
          this.appliquer(c, userId, undefined, "étiquettes retirées");
        } else if (op["type"] === "priority.set") {
          c.prioriteId = op["priority_id"] === null ? null : Number(op["priority_id"]);
          this.appliquer(c, userId, undefined, "priorité");
        } else {
          c.listId = Number(op["list_id"]);
          this.appliquer(c, userId, undefined, "déplacée");
        }
      }
    }
    return { status: 200, data: { updated: valides.length } };
  }
}
