/**
 * Bout en bout : Orqea appelle `POST /agents/tamis/runs` sur la vraie passerelle (secret de
 * service), l'exécuteur différé obtient la délégation et son jeton, lit l'identité, vérifie le
 * périmètre et l'accès, puis appelle `runDeferred` de Tamis avec le lecteur délégué, les outils
 * du déclencheur, le modèle compté et le magasin de clés. Orqea est simulé (routes de travail,
 * de service, d'identité et de quota) ; le modèle est factice.
 */
import { fileURLToPath } from "node:url";
import { EnvAiSourceProvider, ModelResolver, createLinkPolicy, createMemoryLogger, loadAgent } from "@pod/core";
import {
  AgentDailyCap,
  AgentSwitchboard,
  GatewayDeferredRunner,
  MemoryConversationStore,
  MemorySharedState,
  OrqeaDelegationSource,
  OrqeaPlanQuota,
  PodAuthenticator,
  RunRegistry,
  createApp,
  type DeferredRunReport,
  type PodAlert,
} from "@pod/gateway";
import { createDefaultRegistry } from "@pod/tools";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import agentTamis from "../agent.ts";
import { brancherServicesDifferes } from "../src/differe.ts";
import type { Notification } from "../src/socle.ts";
import { creerStockageMemoire } from "../src/stockage-memoire.ts";
import { trieur } from "./aides.ts";
import { HorlogeManuelle } from "./simulation/environnement.ts";
import type { FauxModele } from "./simulation/modeles-factices.ts";
import { A, BOARDS, LISTES, creerMondeDemo, delegationTamis, idEtiquette, idListe, idPriorite } from "./simulation/monde-demo.ts";
import { SECRET_SERVICE_SIMULE, type CarteSim, type OrqeaSimule } from "./simulation/orqea-simule.ts";

const SECRET_RUNS = "secret-runs-orqea-vers-pod-0123456789abcdef";
const DELEGATION = "del_paul_produit";
const TOUS_LES_GESTES = ["label", "priority", "move_same_board"];

afterEach(() => {
  brancherServicesDifferes(null);
});

async function monter(options: { modele?: FauxModele } = {}) {
  const horloge = new HorlogeManuelle("2026-12-10T09:00:00Z");
  const { orqea, carteDeLea } = creerMondeDemo(() => horloge.now());
  const client = orqea.client();
  const logger = createMemoryLogger("debug");
  const modele = options.modele ?? trieur();
  const agent = await loadAgent(agentTamis, fileURLToPath(new URL("..", import.meta.url)));
  const registry = createDefaultRegistry();
  const links = createLinkPolicy({ publicOrigin: "https://orqea.test" });
  const models = new ModelResolver({ sources: new EnvAiSourceProvider({ hasAnthropicKey: true, hasOrqeaAuto: false }), anthropic: modele });
  const state = new MemorySharedState();
  const switches = new AgentSwitchboard(state, [], () => 0);
  const planQuota = new OrqeaPlanQuota(client, null);
  const auth = new PodAuthenticator(client);
  const alerts: PodAlert[] = [];
  const reports: DeferredRunReport[] = [];
  const runner = new GatewayDeferredRunner({
    agents: [agent],
    registry,
    orqea: client,
    auth,
    delegations: new OrqeaDelegationSource(client, SECRET_SERVICE_SIMULE),
    links,
    models,
    state,
    switches,
    planQuota,
    alerts: { raise: (a) => void alerts.push(a) },
    logger,
    now: () => horloge.now(),
    onReport: (r) => reports.push(r),
  });
  const app = createApp({
    agents: [agent],
    registry,
    orqea: client,
    auth,
    links,
    models,
    conversations: new MemoryConversationStore(),
    state,
    runs: new RunRegistry(state),
    switches,
    dailyCap: new AgentDailyCap(state),
    planQuota,
    logger,
    secrets: { runs: SECRET_RUNS },
    deferredRunner: runner,
  });
  // Ce que le socle ne fournit pas encore : stockage de Tamis et notifications (voir `socle.ts`).
  const stockage = creerStockageMemoire(() => horloge.now());
  const notifications: { userId: string; notification: Notification }[] = [];
  let compteur = 0;
  brancherServicesDifferes({
    stockage,
    notifier: { notify: async (ctx, notification) => void notifications.push({ userId: ctx.user.id, notification }) },
    nouvelId: (prefixe) => `${prefixe}_${String(++compteur).padStart(5, "0")}`,
  });

  const poster = (corps: Record<string, unknown>) =>
    request(app).post("/agents/tamis/runs").set("authorization", `Bearer ${SECRET_RUNS}`).send(corps);
  /** Une exécution de bout en bout : acceptée (202), puis terminée ; rend son compte rendu. */
  const executer = async (corps: Record<string, unknown>): Promise<DeferredRunReport> => {
    const avant = reports.length;
    const reponse = await poster(corps);
    expect(reponse.status, JSON.stringify(reponse.body)).toBe(202);
    await runner.idle();
    expect(reports).toHaveLength(avant + 1);
    return reports[avant]!;
  };
  return { horloge, orqea, carteDeLea, modele, agent, alerts, reports, stockage, notifications, logger, poster, executer };
}

/** Corps d'un déclenchement `event`, avec la clé que doit envoyer Orqea (`card.created:<carte>:<révision>`). */
function evenement(carte: Pick<CarteSim, "id" | "boardId" | "listId" | "revision">, surcharge: Record<string, unknown> = {}, cle?: string) {
  return {
    trigger: "event",
    delegationId: DELEGATION,
    idempotencyKey: cle ?? `card.created:${carte.id}:${carte.revision}`,
    event: {
      type: "card.created",
      boardId: String(carte.boardId),
      listId: String(carte.listId),
      cardId: String(carte.id),
      revision: carte.revision,
      source: "form",
      ...surcharge,
    },
  };
}

/** Corps du déclenchement horaire d'une délégation (`schedule:<délégation>:<heure UTC>`). */
function horaire(heure: string, delegationId = DELEGATION) {
  return { trigger: "schedule", delegationId, idempotencyKey: `schedule:${delegationId}:${heure}` };
}

function nouvelleCarte(orqea: OrqeaSimule, titre = "Le paiement échoue sur Android"): CarteSim {
  return orqea.creerCarte({
    listId: LISTES.aTrier,
    titre,
    description: "Le paiement par carte est refusé depuis ce matin sur l'application Android.",
    source: "form",
  }).carte;
}

/** Écritures de travail reçues par Orqea (hors routes de service, d'identité et de quota). */
function ecrituresDeTravail(orqea: OrqeaSimule) {
  return orqea.appels.filter((a) => a.method !== "GET" && !a.path.startsWith("/api/pod/"));
}

function decomptesQuota(orqea: OrqeaSimule): number {
  return orqea.appels.filter((a) => a.path === "/api/pod/ai-executions").length;
}

describe("Tamis sous l'exécuteur différé : POST /agents/tamis/runs", () => {
  it("V1 : une carte créée dans la liste surveillée reçoit une suggestion, rien n'est écrit dans Orqea", async () => {
    const s = await monter();
    delegationTamis(s.orqea);
    const carte = nouvelleCarte(s.orqea);

    const rapport = await s.executer(evenement(carte));

    expect(rapport).toMatchObject({ status: "completed", reason: "suggere", modelTurns: 1, writes: 0, retryable: false });
    const [suggestion, ...autres] = await s.stockage.suggestions.parCarte(carte.id);
    expect(autres).toEqual([]);
    expect(suggestion).toMatchObject({ delegationId: DELEGATION, cardId: carte.id });
    expect(ecrituresDeTravail(s.orqea)).toEqual([]);
    // Délégation et jeton obtenus avec le secret du Pod, quota décompté une fois, au premier tour.
    expect(s.orqea.appels.filter((a) => a.path === `/api/pod/delegations/${DELEGATION}/token`)).toHaveLength(1);
    expect(decomptesQuota(s.orqea)).toBe(1);
    // Toutes les lectures de Tamis passent par le jeton délégué de cette délégation.
    const lectures = s.orqea.appels.filter((a) => a.method === "GET" && a.path.startsWith("/api/mcp/"));
    expect(lectures.length).toBeGreaterThan(3);
    expect(lectures.every((a) => a.delegationId === DELEGATION && a.userId === A.id)).toBe(true);
    // Le modèle a reçu le prompt de l'agent chargé, et seulement l'outil de suggestion pour trier.
    const [requete] = s.modele.requetes;
    expect(requete?.system).toBe(s.agent.systemPromptText);
    const outils = requete?.tools.map((t) => t.name) ?? [];
    expect(outils).toContain("propose_triage");
    expect(outils).not.toContain("apply_triage");
    expect(s.alerts).toEqual([]);
  });

  it("V2 : sous délégation, le tri est appliqué avec les gestes délégués, au nom de Tamis pour Paul", async () => {
    const s = await monter();
    delegationTamis(s.orqea, { allowedWrites: TOUS_LES_GESTES, options: { "tamis.passer_essai": true } });
    const carte = nouvelleCarte(s.orqea);

    const rapport = await s.executer(evenement(carte));

    expect(rapport).toMatchObject({ status: "completed", reason: "applique", writes: 1 });
    const apres = s.orqea.cartes.get(carte.id)!;
    expect(apres.etiquetteIds.sort()).toEqual([idEtiquette(s.orqea, BOARDS.produit, "Bug"), idEtiquette(s.orqea, BOARDS.produit, "Paiement")].sort());
    expect(apres.prioriteId).toBe(idPriorite(s.orqea, BOARDS.produit, "Urgente"));
    expect(apres.listId).toBe(idListe(s.orqea, BOARDS.produit, "Bugs"));
    const activite = s.orqea.activite.filter((x) => x.cardId === carte.id);
    expect(activite.length).toBeGreaterThan(0);
    expect(activite.every((x) => x.auteur === "Tamis, pour Paul")).toBe(true);
    expect(ecrituresDeTravail(s.orqea).every((a) => a.delegationId === DELEGATION)).toBe(true);
    const [tri] = await s.stockage.journal.parCarte(carte.id);
    expect(tri).toMatchObject({ issue: "applique" });

    // Pas de boucle : les événements émis par les écritures de Tamis, rejoués, ne déclenchent rien.
    const requetes = s.modele.requetes.length;
    const emis = s.orqea.evenements.filter((e) => e.cardId === String(carte.id) && e.type !== "card.created");
    expect(emis.length).toBeGreaterThan(0);
    for (const e of emis) {
      const r = await s.executer({ trigger: "event", delegationId: DELEGATION, idempotencyKey: `${e.type}:${e.cardId}:${e.revision}`, event: e });
      expect(r.status).toBe("skipped");
    }
    expect(s.modele.requetes).toHaveLength(requetes);
  });

  it("idempotence : même clé refusée (409) ; une autre clé pour la même carte + révision ne trie pas deux fois", async () => {
    const s = await monter();
    delegationTamis(s.orqea);
    const carte = nouvelleCarte(s.orqea);
    await s.executer(evenement(carte));

    const doublon = await s.poster(evenement(carte));
    expect(doublon.status).toBe(409);
    expect(doublon.body.code).toBe("DUPLICATE_RUN");

    // Orqea renvoie le même événement sous une autre clé : la clé carte + révision de Tamis tient.
    const rapport = await s.executer(evenement(carte, {}, `relivraison:${carte.id}:${carte.revision}`));
    expect(rapport).toMatchObject({ status: "skipped", reason: "deja_traite", modelTurns: 0 });
    expect(s.modele.requetes).toHaveLength(1);
    expect(await s.stockage.suggestions.parCarte(carte.id)).toHaveLength(1);
    expect(decomptesQuota(s.orqea)).toBe(1);
  });

  it("le programme horaire rattrape une carte dont l'événement s'est perdu, une seule fois", async () => {
    const s = await monter();
    delegationTamis(s.orqea);
    s.horloge.avancer(60_000);
    const perdue = nouvelleCarte(s.orqea); // l'événement n'arrive jamais

    s.horloge.avancer(3_600_000);
    const rapport = await s.executer(horaire("2026-12-10T10"));
    expect(rapport).toMatchObject({ status: "completed", reason: "lot_termine", modelTurns: 1 });
    expect(await s.stockage.suggestions.parCarte(perdue.id)).toHaveLength(1);

    // Heure suivante : rien de neuf, rien n'est retrié ; l'événement en retard n'y change rien.
    s.horloge.avancer(3_600_000);
    expect(await s.executer(horaire("2026-12-10T11"))).toMatchObject({ status: "completed", modelTurns: 0 });
    expect(await s.executer(evenement(perdue))).toMatchObject({ status: "skipped", reason: "deja_traite" });
    expect(s.modele.requetes).toHaveLength(1);
  });

  it("une carte d'un board hors de la délégation ne produit rien", async () => {
    const s = await monter();
    delegationTamis(s.orqea, { allowedWrites: TOUS_LES_GESTES, options: { "tamis.passer_essai": true } });
    const deLea = s.orqea.cartes.get(s.carteDeLea)!;
    const compta = s.orqea.creerCarte({ listId: LISTES.comptaEntrees, titre: "Facture à classer", source: "form" }).carte;

    // Board que la délégation ne couvre pas (Juridique, à Léa) : écarté par l'exécuteur.
    expect(await s.executer(evenement(deLea))).toMatchObject({ status: "skipped", reason: "board_not_delegated" });
    // Board de routage de la délégation, mais pas la liste surveillée : écarté aussi.
    expect(await s.executer(evenement(compta))).toMatchObject({ status: "skipped", reason: "list_not_delegated" });
    // Événement forgé : board et liste surveillés, mais la carte est chez Léa. Tamis la relit sous
    // délégation, Orqea répond 404 : rien n'est lu de plus, rien n'est demandé au modèle.
    const forge = evenement({ ...deLea, boardId: BOARDS.produit, listId: LISTES.aTrier }, {}, `forge:${deLea.id}:1`);
    expect(await s.executer(forge)).toMatchObject({ status: "skipped", reason: "carte_introuvable" });

    expect(s.modele.requetes).toEqual([]);
    expect(decomptesQuota(s.orqea)).toBe(0);
    expect(ecrituresDeTravail(s.orqea)).toEqual([]);
    expect(await s.stockage.suggestions.parCarte(deLea.id)).toEqual([]);
    expect(s.orqea.cartes.get(deLea.id)).toEqual(deLea);
  });

  it("quota épuisé : rien n'est demandé au modèle, les cartes attendent, Paul est prévenu une fois, le lot horaire reprend", async () => {
    const s = await monter();
    delegationTamis(s.orqea);
    s.orqea.quotasEpuises.add(A.id);
    const premiere = nouvelleCarte(s.orqea);

    // Refus au premier tour : l'exécuteur arrête l'exécution (et alerte), Tamis met la carte en file.
    expect(await s.executer(evenement(premiere))).toMatchObject({ status: "failed", reason: "quota_exceeded", modelTurns: 0, writes: 0 });
    expect(s.alerts.map((a) => a.kind)).toEqual(["deferred_quota_exhausted"]);
    expect(s.notifications.map((n) => n.notification.title)).toEqual(["Tri Tamis suspendu"]);

    // Pendant la suspension, la carte suivante va en file sans essayer : ni quota, ni alerte de plus.
    const seconde = nouvelleCarte(s.orqea, "Export CSV vide");
    expect(await s.executer(evenement(seconde))).toMatchObject({ status: "completed", reason: "en_file_quota" });
    expect(decomptesQuota(s.orqea)).toBe(1);
    expect(s.alerts).toHaveLength(1);
    expect(s.notifications).toHaveLength(1);
    expect(await s.stockage.file.taille(DELEGATION)).toBe(2);
    expect(s.modele.requetes).toEqual([]);

    // Le quota revient : le lot horaire trie la file et signale la reprise.
    s.orqea.quotasEpuises.delete(A.id);
    s.horloge.avancer(3_600_000);
    expect(await s.executer(horaire("2026-12-10T10"))).toMatchObject({ status: "completed", reason: "lot_termine" });
    expect(await s.stockage.file.taille(DELEGATION)).toBe(0);
    expect(await s.stockage.suggestions.parCarte(premiere.id)).toHaveLength(1);
    expect(await s.stockage.suggestions.parCarte(seconde.id)).toHaveLength(1);
    expect(s.notifications.map((n) => n.notification.title)).toEqual(["Tri Tamis suspendu", "Tri Tamis repris"]);
    expect(s.notifications.every((n) => n.userId === String(A.id))).toBe(true);
  });

  it("aucune lecture sans board : chaque lecture vise un board, la liste ou la carte de la délégation", async () => {
    const s = await monter();
    delegationTamis(s.orqea, { allowedWrites: TOUS_LES_GESTES, options: { "tamis.passer_essai": true } });
    const carte = nouvelleCarte(s.orqea);
    await s.executer(evenement(carte));
    s.horloge.avancer(60_000);
    const perdue = nouvelleCarte(s.orqea, "Export CSV vide depuis la mise à jour");
    s.horloge.avancer(3_600_000);
    await s.executer(horaire("2026-12-10T10"));
    expect(await s.stockage.journal.parCarte(perdue.id)).toHaveLength(1);

    const boards = new Set([BOARDS.produit, BOARDS.compta, BOARDS.marketing].map(String));
    const cartes = new Set([carte.id, perdue.id].map(String));
    const lectures = s.orqea.appels.filter((a) => a.method === "GET");
    for (const a of lectures) {
      const vise =
        a.path === "/api/user/me" || // identité du jeton, lue par l'exécuteur
        a.path === "/api/mcp/boards" || // bornée aux boards demandés (`lireBoardsParmi`)
        boards.has(a.path.match(/^\/api\/mcp\/boards\/(\d+)\/(?:lists|labels|priorities)$/)?.[1] ?? "") ||
        cartes.has(a.path.match(/^\/api\/mcp\/tasks\/(\d+)$/)?.[1] ?? "") ||
        (a.path === "/api/mcp/search" && a.query["board_id"] === String(BOARDS.produit)) ||
        a.path === `/api/mcp/lists/${LISTES.aTrier}/tasks`;
      expect(vise, `${a.path} ${JSON.stringify(a.query)}`).toBe(true);
    }
    // Ni tâches de l'utilisateur, ni notifications, ni minuteur.
    expect(lectures.some((a) => ["/api/mcp/tasks", "/api/mcp/notifications", "/api/mcp/timer"].includes(a.path))).toBe(false);
  });

  it("délégation invalide pour Tamis : arrêtée, et Orqea en est prévenu", async () => {
    const s = await monter();
    delegationTamis(s.orqea, { tools: ["propose_merge"] }); // sans propose_triage
    const carte = nouvelleCarte(s.orqea);

    expect(await s.executer(evenement(carte))).toMatchObject({ status: "stopped", reason: "delegation_invalide" });
    expect(s.orqea.arrets).toEqual([{ delegationId: DELEGATION, agentId: "tamis", reason: "delegation_invalide" }]);
    expect(s.modele.requetes).toEqual([]);
  });
});
