/**
 * Orqea simulé, en mémoire, pour les tests et les evals de Tamis. Le backend réel
 * n'étant pas accessible, ce faux serveur reproduit le contrat attendu
 * (`ORQEA_CONTRAT.md`) : jetons `pod` (utilisateur ou délégation), droits par board
 * (404 hors droits), boards chiffrés fermés au Pod, révision des cartes, `If-Match`,
 * marque d'auteur délégué (« Tamis, pour Paul »), événements de la file sortante et
 * règles de board.
 *
 * Il enregistre chaque appel reçu (`appels`) : les tests vérifient ce que Tamis a
 * tenté, pas seulement ce qu'Orqea a accepté.
 */
import type {
  AgentEvent,
  ApiCall,
  Delegation,
  EventActor,
  OrqeaClient,
  OrqeaRequest,
  OrqeaResponse,
  UserContext,
} from "../src/socle.js";
import { createUserContext, erreurDepuisStatut, PodToken, readPodToken } from "../src/socle.js";
import { motsSignificatifs } from "../../../packages/tools/src/tamis/texte.js";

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
  readonly auteur: EventActor;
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
  readonly acteur: EventActor;
  readonly revision: number;
}

export interface DelegationSim {
  readonly id: string;
  readonly userId: number;
  readonly agentId: string;
  readonly boardIds: number[];
  readonly listId: number;
  readonly tools: string[];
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
  readonly query: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly body: Readonly<Record<string, unknown>> | undefined;
  readonly userId: number | null;
  readonly delegationId: string | null;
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

type Reponse = { status: number; data?: unknown };

function nonTrouve(): Reponse {
  return { status: 404 };
}

export class OrqeaSimule implements OrqeaClient {
  readonly utilisateurs = new Map<number, UtilisateurSim>();
  readonly boards = new Map<number, BoardSim>();
  readonly listes = new Map<number, ListeSim>();
  readonly etiquettes = new Map<number, EtiquetteSim>();
  readonly priorites = new Map<number, PrioriteSim>();
  readonly cartes = new Map<number, CarteSim>();
  readonly commentaires: CommentaireSim[] = [];
  readonly activite: ActiviteSim[] = [];
  readonly delegations = new Map<string, DelegationSim>();
  readonly evenements: AgentEvent[] = [];
  readonly appels: AppelRecu[] = [];
  readonly regles: RegleSim[] = [];
  options: OptionsSimulation = {};
  private readonly jetons = new Map<string, JetonSim>();
  private prochainIdCarte = 5000;
  private prochainJeton = 1;
  /** Horloge de la simulation (dates de création des cartes). */
  maintenant: () => Date = () => new Date("2026-12-10T09:00:00Z");

  // -------------------------------------------------------------------------
  // Mise en place du monde
  // -------------------------------------------------------------------------

  ajouterUtilisateur(id: number, nom: string): UtilisateurSim {
    const u = { id, nom, versionJeton: 1 };
    this.utilisateurs.set(id, u);
    return u;
  }

  ajouterBoard(b: { id: number; titre: string; proprietaireId: number; membres?: number[]; chiffre?: boolean }) {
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
    acteur?: EventActor;
    id?: number;
    etiquetteIds?: number[];
    prioriteId?: number | null;
  }): { carte: CarteSim; evenement: AgentEvent } {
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
    const evenement: AgentEvent = {
      type: "card.created",
      boardId: carte.boardId,
      listId: carte.listId,
      cardId: carte.id,
      revision: carte.revision,
      actor: acteur,
      source: c.source,
      id: `evt_${this.evenements.length + 1}`,
      occurredAt: carte.creeeLe,
    };
    this.evenements.push(evenement);
    return { carte, evenement };
  }

  // -------------------------------------------------------------------------
  // Jetons, délégations, contexte (ce que ferait la passerelle avec GET /api/me)
  // -------------------------------------------------------------------------

  emettreJeton(userId: number): string {
    const u = this.utilisateurs.get(userId);
    if (!u) throw new Error("Utilisateur inconnu");
    const jeton = `pod_u${userId}_${this.prochainJeton++}`;
    this.jetons.set(jeton, { userId, version: u.versionJeton });
    return jeton;
  }

  creerDelegation(d: Omit<DelegationSim, "revoquee" | "createdAt" | "options"> & {
    createdAt?: string;
    options?: Record<string, string | number | boolean>;
  }): DelegationSim {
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

  /** Contexte tel que la passerelle le construit après vérification du jeton. */
  contexte(jeton: string, correlationId = "corr-test"): UserContext {
    const info = this.jetons.get(jeton);
    if (!info) throw new Error("Jeton inconnu");
    const u = this.utilisateurs.get(info.userId);
    if (!u) throw new Error("Utilisateur inconnu");
    const d = info.delegationId ? this.delegations.get(info.delegationId) : undefined;
    const delegation: Delegation | undefined = d
      ? {
          id: d.id,
          agentId: d.agentId,
          boardIds: d.boardIds,
          listId: d.listId,
          tools: d.tools,
          allowedWrites: d.allowedWrites,
          createdAt: d.createdAt,
          options: d.options,
        }
      : undefined;
    return createUserContext({
      user: { id: u.id, name: u.nom },
      pod: PodToken.fromRaw(jeton),
      ...(delegation ? { delegation } : {}),
      correlationId,
    });
  }

  // -------------------------------------------------------------------------
  // Droits
  // -------------------------------------------------------------------------

  private accesBoard(userId: number, boardId: number): boolean {
    const b = this.boards.get(boardId);
    return b !== undefined && (b.proprietaireId === userId || b.membres.includes(userId));
  }

  private identifier(req: OrqeaRequest, ctx: UserContext):
    | { ok: true; userId: number; delegation: DelegationSim | undefined }
    | { ok: false } {
    let valeur: string;
    try {
      valeur = readPodToken(ctx.pod);
    } catch {
      return { ok: false };
    }
    const info = this.jetons.get(valeur);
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
    void req;
    return { ok: true, userId: info.userId, delegation: undefined };
  }

  /** Board dont le contenu est lisible : accessible, non chiffré, dans la délégation le cas échéant. */
  private boardLisible(userId: number, delegation: DelegationSim | undefined, boardId: number): BoardSim | undefined {
    const b = this.boards.get(boardId);
    if (!b || !this.accesBoard(userId, boardId) || b.chiffre) return undefined;
    if (delegation && !delegation.boardIds.includes(boardId)) return undefined;
    return b;
  }

  // -------------------------------------------------------------------------
  // Client API
  // -------------------------------------------------------------------------

  async request<T>(ctx: UserContext, req: OrqeaRequest): Promise<OrqeaResponse<T>> {
    const id = this.identifier(req, ctx);
    let reponse: Reponse;
    if (this.options.indisponible) reponse = { status: 503 };
    else if (!id.ok) reponse = { status: 401 };
    else reponse = this.router(req, id.userId, id.delegation);
    this.appels.push({
      method: req.method,
      path: req.path,
      query: { ...(req.query ?? {}) },
      body: req.body ? { ...req.body } : undefined,
      userId: id.ok ? id.userId : null,
      delegationId: id.ok ? (id.delegation?.id ?? null) : null,
      ifMatch: req.ifMatchRevision,
      statut: reponse.status,
    });
    if (reponse.status >= 200 && reponse.status < 300) {
      return { ok: true, status: reponse.status, data: reponse.data as T };
    }
    return { ok: false, status: reponse.status, error: erreurDepuisStatut(reponse.status) };
  }

  /** Le front exécute une proposition acceptée, avec la session de l'utilisateur. */
  async executerAppel(ctx: UserContext, appel: ApiCall): Promise<OrqeaResponse<unknown>> {
    return this.request(ctx, { method: appel.method, path: appel.path, ...(appel.body ? { body: appel.body } : {}) });
  }

  private router(req: OrqeaRequest, userId: number, delegation: DelegationSim | undefined): Reponse {
    const p = req.path;
    let m: RegExpMatchArray | null;
    if (req.method === "GET") {
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)$/))) return this.getBoard(userId, delegation, Number(m[1]));
      if ((m = p.match(/^\/api\/mcp\/cards\/search$/))) return this.rechercher(userId, delegation, req.query ?? {});
      if ((m = p.match(/^\/api\/mcp\/cards\/(\d+)$/))) return this.getCarte(userId, delegation, Number(m[1]));
      if ((m = p.match(/^\/api\/mcp\/boards\/(\d+)\/(lists|labels|priorities)$/))) {
        return this.getVocabulaire(userId, delegation, Number(m[1]), m[2] as "lists" | "labels" | "priorities");
      }
      if ((m = p.match(/^\/api\/mcp\/lists\/(\d+)\/cards$/))) {
        return this.getCartesDeListe(userId, delegation, Number(m[1]), req.query ?? {});
      }
      return nonTrouve();
    }
    // Écritures du Pod (jeton délégué) : routes de travail /api/mcp.
    if ((m = p.match(/^\/api\/mcp\/cards\/(\d+)\/(labels|priority|move)$/))) {
      if (!delegation) return nonTrouve();
      return this.ecrire(userId, delegation, Number(m[1]), m[2] as "labels" | "priority" | "move", req);
    }
    // Écritures du front (session de l'utilisateur) : jamais avec un jeton délégué.
    if (p.startsWith("/api/cards/")) {
      if (delegation) return nonTrouve();
      return this.ecrireFront(userId, req);
    }
    return nonTrouve();
  }

  private getBoard(userId: number, delegation: DelegationSim | undefined, boardId: number): Reponse {
    const b = this.boards.get(boardId);
    if (!b || !this.accesBoard(userId, boardId)) return nonTrouve();
    if (delegation && !delegation.boardIds.includes(boardId)) return nonTrouve();
    // Un board chiffré n'expose que son existence : ni titre ni contenu.
    return { status: 200, data: { board: { id: b.id, title: b.chiffre ? null : b.titre, encrypted: b.chiffre } } };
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
        ...(c.auteur.userId !== undefined ? { user_id: c.auteur.userId } : {}),
        ...(c.auteur.agentId !== undefined ? { agent_id: c.auteur.agentId } : {}),
        ...(c.auteur.via ? { via: [...c.auteur.via] } : {}),
      },
    };
  }

  private getCarte(userId: number, delegation: DelegationSim | undefined, cardId: number): Reponse {
    const c = this.cartes.get(cardId);
    if (!c || !this.boardLisible(userId, delegation, c.boardId)) return nonTrouve();
    return { status: 200, data: { card: this.carteJson(c) } };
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

  private rechercher(
    userId: number,
    delegation: DelegationSim | undefined,
    query: Readonly<Record<string, string | number | boolean | undefined>>,
  ): Reponse {
    const mots = motsSignificatifs(String(query["q"] ?? ""));
    const boardFiltre = typeof query["board_id"] === "number" ? query["board_id"] : Number(query["board_id"] ?? NaN);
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
        const motsCarte = new Set(motsSignificatifs(`${c.titre} ${c.titre} ${c.description}`).map(racine));
        let score = 0;
        for (const r of racines) if (motsCarte.has(r)) score += 1;
        return { c, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.c.id - a.c.id)
      .slice(0, limite)
      .map(({ c }) => ({ id: c.id, board_id: c.boardId, list_id: c.listId, title: c.titre }));
    return { status: 200, data: { cards: trouvees } };
  }

  private getCartesDeListe(
    userId: number,
    delegation: DelegationSim | undefined,
    listId: number,
    query: Readonly<Record<string, string | number | boolean | undefined>>,
  ): Reponse {
    const liste = this.listes.get(listId);
    if (!liste || !this.boardLisible(userId, delegation, liste.boardId)) return nonTrouve();
    const apres = typeof query["created_after"] === "string" ? query["created_after"] : "";
    const limite = Math.min(Number(query["limit"] ?? 50), 200);
    const cards = [...this.cartes.values()]
      .filter((c) => c.listId === listId && !c.archivee && c.creeeLe >= apres)
      .sort((a, b) => a.creeeLe.localeCompare(b.creeeLe) || a.id - b.id)
      .slice(0, limite)
      .map((c) => this.carteJson(c));
    return { status: 200, data: { cards } };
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
    const acteur: EventActor = agentId ? { type: "agent", userId, agentId } : { type: "user", userId };
    this.activite.push({ cardId: c.id, action, auteur: this.auteurAffiche(userId, agentId), acteur, revision: c.revision });
    this.evenements.push({
      type: "card.updated",
      boardId: c.boardId,
      listId: c.listId,
      cardId: c.id,
      revision: c.revision,
      actor: acteur,
      source: agentId ? "agent" : "manual",
    });
  }

  private declencherRegles(c: CarteSim, acteur: EventActor): void {
    for (const regle of this.regles) {
      if (regle.quandListe !== c.listId) continue;
      // La chaîne causale est propagée : une carte créée par une règle que Tamis a
      // déclenchée porte `via: ["tamis"]`.
      const via = [...(acteur.via ?? []), ...(acteur.agentId ? [acteur.agentId] : [])];
      this.creerCarte({
        listId: regle.creerDansListe,
        titre: `Suivi : ${c.titre}`,
        source: "rule",
        acteur: { type: "system", ...(via.length > 0 ? { via } : {}) },
      });
    }
  }

  private ecrire(
    userId: number,
    delegation: DelegationSim,
    cardId: number,
    quoi: "labels" | "priority" | "move",
    req: OrqeaRequest,
  ): Reponse {
    const c = this.cartes.get(cardId);
    if (!c || c.archivee || !this.boardLisible(userId, delegation, c.boardId)) return nonTrouve();
    if (req.ifMatchRevision !== undefined && req.ifMatchRevision !== c.revision) return { status: 409 };
    const body = req.body ?? {};
    if (quoi === "labels") {
      const e = this.etiquettes.get(Number(body["label_id"]));
      if (!e || e.boardId !== c.boardId) return { status: 422 };
      if (!c.etiquetteIds.includes(e.id)) c.etiquetteIds.push(e.id);
      this.appliquer(c, userId, delegation.agentId, `étiquette ${e.titre}`);
    } else if (quoi === "priority") {
      const pr = this.priorites.get(Number(body["priority_id"]));
      if (!pr || pr.boardId !== c.boardId) return { status: 422 };
      c.prioriteId = pr.id;
      this.appliquer(c, userId, delegation.agentId, `priorité ${pr.titre}`);
    } else {
      const l = this.listes.get(Number(body["list_id"]));
      if (!l || l.boardId !== c.boardId) return { status: 422 };
      c.listId = l.id;
      this.appliquer(c, userId, delegation.agentId, `déplacée vers ${l.titre}`);
      this.declencherRegles(c, { type: "agent", userId, agentId: delegation.agentId });
    }
    return { status: 200, data: { card: { id: c.id, revision: c.revision } } };
  }

  private ecrireFront(userId: number, req: OrqeaRequest): Reponse {
    const m = req.path.match(/^\/api\/cards\/(\d+)(?:\/(labels|move|comments|move-board)(?:\/(\d+))?)?$/);
    if (!m) return nonTrouve();
    const c = this.cartes.get(Number(m[1]));
    if (!c || c.archivee || !this.boardLisible(userId, undefined, c.boardId)) return nonTrouve();
    const body = req.body ?? {};
    const sous = m[2];
    if (sous === "labels" && req.method === "POST") {
      const e = this.etiquettes.get(Number(body["label_id"]));
      if (!e || e.boardId !== c.boardId) return { status: 422 };
      if (!c.etiquetteIds.includes(e.id)) c.etiquetteIds.push(e.id);
      this.appliquer(c, userId, undefined, `étiquette ${e.titre}`);
    } else if (sous === "labels" && req.method === "DELETE" && m[3]) {
      c.etiquetteIds = c.etiquetteIds.filter((id) => id !== Number(m[3]));
      this.appliquer(c, userId, undefined, "étiquette retirée");
    } else if (sous === undefined && req.method === "PUT") {
      if ("priority_id" in body) {
        const valeur = body["priority_id"];
        if (valeur !== null) {
          const pr = this.priorites.get(Number(valeur));
          if (!pr || pr.boardId !== c.boardId) return { status: 422 };
        }
        c.prioriteId = valeur === null ? null : Number(valeur);
      }
      this.appliquer(c, userId, undefined, "carte modifiée");
    } else if (sous === "move" && req.method === "POST") {
      const l = this.listes.get(Number(body["list_id"]));
      if (!l || l.boardId !== c.boardId) return { status: 422 };
      c.listId = l.id;
      this.appliquer(c, userId, undefined, `déplacée vers ${l.titre}`);
    } else if (sous === "comments" && req.method === "POST") {
      this.commentaires.push({ cardId: c.id, auteur: this.auteurAffiche(userId, undefined), contenu: String(body["content"] ?? "") });
      this.appliquer(c, userId, undefined, "commentaire");
    } else if (sous === "move-board" && req.method === "POST") {
      const b = this.boardLisible(userId, undefined, Number(body["board_id"]));
      const l = this.listes.get(Number(body["list_id"]));
      if (!b || !l || l.boardId !== b.id) return nonTrouve();
      c.boardId = b.id;
      c.listId = l.id;
      c.etiquetteIds = [];
      c.prioriteId = null;
      this.appliquer(c, userId, undefined, `déplacée vers le board ${b.titre}`);
    } else {
      return nonTrouve();
    }
    return { status: 200, data: { card: { id: c.id, revision: c.revision } } };
  }
}
