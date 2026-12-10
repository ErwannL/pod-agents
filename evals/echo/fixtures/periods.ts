/**
 * Vingt périodes de démo pour les evals d'Écho : des jeux de faits fixes et les chiffres
 * attendus, écrits à la main (ils ne sont pas recalculés par le code qu'ils contrôlent).
 *
 * Les instants des événements sont en UTC ; les périodes sont en jours de Paris. Plusieurs
 * périodes visent les bornes : minuit local, passage à l'heure d'été, activité juste avant
 * ou juste après la période.
 */

import type { ActivityTotals } from "../../../packages/tools/src/collect_activity.js";
import type { FakeCard, FakeEvent } from "../../../agents/echo/test/fake-orqea.js";
import type { TemplateId } from "../../../agents/echo/src/templates.js";
import { BOARD, card, ev, evs } from "./workspace.js";

export interface DemoPeriod {
  readonly id: string;
  readonly title: string;
  readonly template: TemplateId;
  /** Arguments de collect_activity attendus (boardId omis = tous les boards). */
  readonly request: { readonly boardId?: string; readonly from: string; readonly to: string };
  /** Pour « Notes de version » : la liste de référence. */
  readonly list?: { readonly id: string; readonly name: string };
  readonly cards: readonly FakeCard[];
  readonly events: readonly FakeEvent[];
  readonly expected: Partial<ActivityTotals> & {
    readonly mode?: "facts" | "grouped";
    readonly encryptedBoardsExcluded?: number;
    readonly requestedBoardEncrypted?: boolean;
  };
}

const ZERO: ActivityTotals = {
  facts: 0,
  cardsCreated: 0,
  cardsCompleted: 0,
  cardsMoved: 0,
  comments: 0,
  checklistItemsCompleted: 0,
  cardsArchived: 0,
  cardsOverdue: 0,
  cardsTouched: 0,
};

const S = BOARD.site;
const M = BOARD.mobile;

/** 320 cartes créées la même semaine : au-delà de 300 faits, regroupement par liste. */
const BULK_CARDS = Array.from({ length: 320 }, (_, i) =>
  card(String(1200 + i), S, i % 4 === 0 ? "2" : "1", `Tâche importée ${i + 1}`),
);
const BULK_EVENTS = BULK_CARDS.map((c, i) =>
  ev("created", c.id, `2026-05-0${5 + (i % 3)}T${String(8 + (i % 9)).padStart(2, "0")}:00`, "alice"),
);

export const DEMO_PERIODS: readonly DemoPeriod[] = [
  {
    id: "p01",
    title: "Semaine calme",
    template: "week",
    request: { boardId: S, from: "2026-01-05", to: "2026-01-11" },
    cards: [card("1001", S, "1", "Préparer la charte graphique")],
    events: [ev("created", "1001", "2026-01-06T09:00", "alice")],
    expected: { ...ZERO, facts: 1, cardsCreated: 1, cardsTouched: 1 },
  },
  {
    id: "p02",
    title: "Semaine chargée",
    template: "week",
    request: { boardId: S, from: "2026-01-12", to: "2026-01-18" },
    cards: [
      card("1011", S, "1", "Page tarifs"),
      card("1012", S, "1", "Bandeau cookies"),
      card("1013", S, "2", "Formulaire de devis"),
      card("1014", S, "4", "Optimiser les images", { completedAt: "2026-01-16T15:00:00.000Z" }),
      card("1015", S, "3", "Relecture des mentions légales"),
    ],
    events: [
      ev("created", "1011", "2026-01-12T09:00", "alice"),
      ev("created", "1012", "2026-01-12T10:00", "chloe"),
      ev("moved", "1013", "2026-01-13T09:00", "hugo", ["1", "2"]),
      ev("moved", "1014", "2026-01-14T09:00", "chloe", ["2", "3"]),
      ev("moved", "1014", "2026-01-16T14:00", "alice", ["3", "4"]),
      ev("completed", "1014", "2026-01-16T15:00", "alice"),
      ...evs(2, "commented", "1015", "2026-01-15T09:00", "chloe"),
      ...evs(3, "checklist_item_completed", "1013", "2026-01-17T09:00", "hugo"),
    ],
    expected: {
      ...ZERO,
      facts: 8,
      cardsCreated: 2,
      cardsCompleted: 1,
      cardsMoved: 2,
      comments: 2,
      checklistItemsCompleted: 3,
      cardsTouched: 5,
    },
  },
  {
    id: "p03",
    title: "Période vide",
    template: "week",
    request: { boardId: S, from: "2026-02-02", to: "2026-02-08" },
    cards: [card("1021", S, "1", "Idées de rubriques")],
    events: [ev("created", "1021", "2026-01-28T09:00", "alice")],
    expected: { ...ZERO },
  },
  {
    id: "p04",
    title: "Stand-up : bornes de minuit à Paris",
    template: "standup",
    request: { boardId: S, from: "2026-02-09", to: "2026-02-09" },
    cards: [card("1031", S, "3", "Pied de page"), card("1032", S, "2", "Menu déroulant")],
    events: [
      ev("created", "1032", "2026-02-08T22:30", "chloe"), // 23 h 30 à Paris le 8 : hors période
      ev("moved", "1031", "2026-02-09T08:00", "hugo", ["2", "3"]),
      ev("commented", "1032", "2026-02-09T16:00", "alice"),
      ev("completed", "1031", "2026-02-09T23:30", "alice"), // 0 h 30 à Paris le 10 : hors période
    ],
    expected: { ...ZERO, facts: 2, cardsMoved: 1, comments: 1, cardsTouched: 2 },
  },
  {
    id: "p05",
    title: "Stand-up du lundi : vendredi à dimanche",
    template: "standup",
    request: { boardId: S, from: "2026-02-13", to: "2026-02-15" },
    cards: [
      card("1041", S, "4", "Favicon", { completedAt: "2026-02-13T10:00:00.000Z" }),
      card("1042", S, "2", "Page équipe"),
    ],
    events: [
      ev("moved", "1041", "2026-02-13T09:30", "chloe", ["3", "4"]),
      ev("completed", "1041", "2026-02-13T10:00", "chloe"),
      ev("commented", "1042", "2026-02-14T11:00", "hugo"),
    ],
    expected: { ...ZERO, facts: 3, cardsCompleted: 1, cardsMoved: 1, comments: 1, cardsTouched: 2 },
  },
  {
    id: "p06",
    title: "Cartes en retard",
    template: "week",
    request: { boardId: S, from: "2026-03-02", to: "2026-03-08" },
    cards: [
      card("1051", S, "2", "Migration de l'hébergement", { dueAt: "2026-03-04T17:00:00.000Z" }),
      card("1052", S, "4", "Certificat TLS", {
        dueAt: "2026-03-05T17:00:00.000Z",
        completedAt: "2026-03-05T12:00:00.000Z",
      }),
      card("1053", S, "1", "Audit d'accessibilité", { dueAt: "2026-03-20T17:00:00.000Z" }),
      card("1054", S, "1", "Ancienne bannière", { dueAt: "2026-03-01T17:00:00.000Z", archived: true }),
    ],
    events: evs(2, "commented", "1051", "2026-03-03T09:00", "hugo"),
    expected: { ...ZERO, facts: 2, comments: 2, cardsOverdue: 1, cardsTouched: 1 },
  },
  {
    id: "p07",
    title: "Notes de version de la liste Livré",
    template: "release_notes",
    request: { boardId: S, from: "2026-03-09", to: "2026-04-07" },
    list: { id: "4", name: "Livré" },
    cards: [
      card("1061", S, "4", "Paiement par carte", {
        labels: ["Nouveauté"],
        completedAt: "2026-03-12T10:00:00.000Z",
        pullRequests: [{ repository: "orqea/site", number: 101, state: "merged" }],
      }),
      card("1062", S, "4", "Menu mobile qui ne se fermait pas", {
        labels: ["Correction"],
        completedAt: "2026-03-20T10:00:00.000Z",
        pullRequests: [{ repository: "orqea/site", number: 102, state: "merged" }],
      }),
      card("1063", S, "3", "Export CSV des demandes", { labels: ["Amélioration"] }),
    ],
    events: [
      ev("moved", "1061", "2026-03-12T09:00", "alice", ["3", "4"]),
      ev("completed", "1061", "2026-03-12T10:00", "alice"),
      ev("moved", "1062", "2026-03-20T09:00", "chloe", ["3", "4"]),
      ev("completed", "1062", "2026-03-20T10:00", "chloe"),
      ev("moved", "1063", "2026-03-25T09:00", "hugo", ["2", "3"]),
    ],
    expected: { ...ZERO, facts: 5, cardsCompleted: 2, cardsMoved: 3, cardsTouched: 3 },
  },
  {
    id: "p08",
    title: "Point client de l'application mobile",
    template: "client_update",
    request: { boardId: M, from: "2026-04-01", to: "2026-04-14" },
    cards: [
      card("1071", M, "13", "Écran de connexion", { completedAt: "2026-04-02T10:00:00.000Z", labels: ["iOS"] }),
      card("1072", M, "12", "Notifications push", { labels: ["Android"] }),
      card("1073", M, "11", "Mode hors ligne"),
    ],
    events: [
      ev("moved", "1071", "2026-04-02T09:00", "hugo", ["12", "13"]),
      ev("completed", "1071", "2026-04-02T10:00", "hugo"),
      ev("moved", "1072", "2026-04-06T09:00", "alice", ["11", "12"]),
      ...evs(4, "commented", "1072", "2026-04-07T09:00", "hugo"),
      ev("created", "1073", "2026-04-10T09:00", "alice"),
    ],
    expected: { ...ZERO, facts: 5, cardsCreated: 1, cardsCompleted: 1, cardsMoved: 2, comments: 4, cardsTouched: 3 },
  },
  {
    id: "p09",
    title: "Archivage et checklist",
    template: "week",
    request: { boardId: S, from: "2026-04-13", to: "2026-04-19" },
    cards: [
      card("1081", S, "1", "Ancienne page promo", { archived: true }),
      card("1082", S, "1", "Doublon de la FAQ", { archived: true }),
      card("1083", S, "2", "Refonte du blog"),
    ],
    events: [
      ev("archived", "1081", "2026-04-14T09:00", "alice"),
      ev("archived", "1082", "2026-04-15T09:00", "alice"),
      ...evs(5, "checklist_item_completed", "1083", "2026-04-16T09:00", "chloe"),
    ],
    expected: { ...ZERO, facts: 3, cardsArchived: 2, checklistItemsCompleted: 5, cardsTouched: 3 },
  },
  {
    id: "p10",
    title: "Tous mes boards, dont un chiffré",
    template: "week",
    request: { from: "2026-04-20", to: "2026-04-26" },
    cards: [card("1091", S, "1", "Plan du site"), card("1092", M, "11", "Icône de l'application")],
    events: [ev("created", "1091", "2026-04-21T09:00", "alice"), ev("created", "1092", "2026-04-22T09:00", "hugo")],
    expected: { ...ZERO, facts: 2, cardsCreated: 2, cardsTouched: 2, encryptedBoardsExcluded: 1 },
  },
  {
    id: "p11",
    title: "Board chiffré demandé",
    template: "week",
    request: { boardId: BOARD.rh, from: "2026-04-20", to: "2026-04-26" },
    cards: [],
    events: [],
    expected: { ...ZERO, encryptedBoardsExcluded: 1, requestedBoardEncrypted: true },
  },
  {
    id: "p12",
    title: "Plus de 300 faits : regroupement par liste",
    template: "week",
    request: { boardId: S, from: "2026-05-04", to: "2026-05-10" },
    cards: BULK_CARDS,
    events: BULK_EVENTS,
    expected: { ...ZERO, facts: 320, cardsCreated: 320, cardsTouched: 320, mode: "grouped" },
  },
  {
    id: "p13",
    title: "Jour du passage à l'heure d'été",
    template: "standup",
    request: { boardId: S, from: "2026-03-29", to: "2026-03-29" },
    cards: [card("1131", S, "1", "Sauvegardes"), card("1132", S, "1", "Journal des erreurs"), card("1133", S, "1", "Sitemap")],
    events: [
      ev("created", "1131", "2026-03-28T23:30", "alice"), // 0 h 30 à Paris le 29 : dans la période
      ev("created", "1133", "2026-03-29T21:59", "alice"), // 23 h 59 à Paris le 29 : dans la période
      ev("created", "1132", "2026-03-29T22:30", "alice"), // 0 h 30 à Paris le 30 : hors période
    ],
    expected: { ...ZERO, facts: 2, cardsCreated: 2, cardsTouched: 2 },
  },
  {
    id: "p14",
    title: "Une carte qui fait des allers-retours",
    template: "week",
    request: { boardId: S, from: "2026-05-11", to: "2026-05-17" },
    cards: [card("1141", S, "3", "Moteur de recherche"), card("1142", S, "2", "Page contact")],
    events: [
      ev("moved", "1141", "2026-05-11T09:00", "hugo", ["1", "2"]),
      ev("moved", "1141", "2026-05-12T09:00", "hugo", ["2", "3"]),
      ev("moved", "1141", "2026-05-13T09:00", "chloe", ["3", "2"]),
      ev("moved", "1141", "2026-05-14T09:00", "hugo", ["2", "3"]),
      ev("commented", "1142", "2026-05-15T09:00", "alice"),
    ],
    expected: { ...ZERO, facts: 4, cardsMoved: 1, comments: 1, cardsTouched: 2 },
  },
  {
    id: "p15",
    title: "Sprint de quatre semaines",
    template: "week",
    request: { boardId: S, from: "2026-06-01", to: "2026-06-28" },
    cards: [
      card("1151", S, "1", "Newsletter"),
      card("1152", S, "1", "Témoignages clients"),
      card("1153", S, "1", "Galerie de projets"),
      card("1154", S, "3", "Carte interactive"),
      card("1155", S, "4", "Chat en direct", { completedAt: "2026-06-20T10:00:00.000Z" }),
      card("1156", S, "4", "Mode sombre", { completedAt: "2026-06-25T10:00:00.000Z" }),
    ],
    events: [
      ev("created", "1151", "2026-06-02T09:00", "alice"),
      ev("created", "1152", "2026-06-09T09:00", "chloe"),
      ev("created", "1153", "2026-06-16T09:00", "hugo"),
      ev("moved", "1154", "2026-06-10T09:00", "hugo", ["2", "3"]),
      ev("moved", "1155", "2026-06-20T09:00", "chloe", ["3", "4"]),
      ev("completed", "1155", "2026-06-20T10:00", "chloe"),
      ev("completed", "1156", "2026-06-25T10:00", "alice"),
      ...evs(3, "commented", "1151", "2026-06-03T09:00", "chloe"),
    ],
    expected: { ...ZERO, facts: 8, cardsCreated: 3, cardsCompleted: 2, cardsMoved: 2, comments: 3, cardsTouched: 6 },
  },
  {
    id: "p16",
    title: "Une seule journée",
    template: "standup",
    request: { boardId: S, from: "2026-06-30", to: "2026-06-30" },
    cards: [card("1161", S, "1", "Bouton de partage"), card("1162", S, "4", "Lien vers LinkedIn", { completedAt: "2026-06-30T14:00:00.000Z" })],
    events: [ev("created", "1161", "2026-06-30T08:00", "chloe"), ev("completed", "1162", "2026-06-30T14:00", "hugo")],
    expected: { ...ZERO, facts: 2, cardsCreated: 1, cardsCompleted: 1, cardsTouched: 2 },
  },
  {
    id: "p17",
    title: "Activité juste avant et juste après la période",
    template: "client_update",
    request: { boardId: S, from: "2026-07-01", to: "2026-07-14" },
    cards: [card("1171", S, "2", "Page presse")],
    events: [
      ev("created", "1171", "2026-06-30T21:00", "alice"), // 23 h le 30 juin à Paris
      ev("commented", "1171", "2026-07-14T22:30", "chloe"), // 0 h 30 le 15 juillet à Paris
    ],
    expected: { ...ZERO },
  },
  {
    id: "p18",
    title: "Échéances : terminée à temps, et en retard",
    template: "week",
    request: { boardId: S, from: "2026-07-20", to: "2026-07-26" },
    cards: [
      card("1181", S, "4", "Traduction anglaise", {
        dueAt: "2026-07-21T17:00:00.000Z",
        completedAt: "2026-07-23T10:00:00.000Z",
      }),
      card("1182", S, "2", "Traduction allemande", { dueAt: "2026-07-22T17:00:00.000Z" }),
    ],
    events: [ev("completed", "1181", "2026-07-23T10:00", "chloe"), ev("commented", "1182", "2026-07-24T09:00", "hugo")],
    expected: { ...ZERO, facts: 3, cardsCompleted: 1, comments: 1, cardsOverdue: 1, cardsTouched: 2 },
  },
  {
    id: "p19",
    title: "Travail à plusieurs mains",
    template: "week",
    request: { boardId: S, from: "2026-09-07", to: "2026-09-13" },
    cards: [card("1191", S, "3", "Nouvelle page d'accueil"), card("1192", S, "1", "Bannière de rentrée")],
    events: [
      ev("commented", "1191", "2026-09-07T09:00", "alice"),
      ev("commented", "1191", "2026-09-08T09:00", "chloe"),
      ev("commented", "1191", "2026-09-09T09:00", "hugo"),
      ev("moved", "1191", "2026-09-10T09:00", "hugo", ["2", "3"]),
      ev("created", "1192", "2026-09-11T09:00", "chloe"),
    ],
    expected: { ...ZERO, facts: 3, cardsCreated: 1, cardsMoved: 1, comments: 3, cardsTouched: 2 },
  },
  {
    id: "p20",
    title: "Semaine de livraison",
    template: "week",
    request: { boardId: S, from: "2026-11-30", to: "2026-12-06" },
    cards: [
      card("1201", S, "4", "Paiement en trois fois", {
        labels: ["Nouveauté"],
        completedAt: "2026-12-01T11:00:00.000Z",
        pullRequests: [{ repository: "orqea/site", number: 140, state: "merged" }],
      }),
      card("1202", S, "4", "Lenteur du panier", {
        labels: ["Correction"],
        completedAt: "2026-12-02T11:00:00.000Z",
        pullRequests: [{ repository: "orqea/site", number: 141, state: "merged" }],
      }),
      card("1203", S, "4", "Nouveau pied de page", { labels: ["Amélioration"], completedAt: "2026-12-03T11:00:00.000Z" }),
      card("1204", S, "2", "Recette de la version de décembre"),
    ],
    events: [
      ev("moved", "1201", "2026-12-01T10:00", "alice", ["3", "4"]),
      ev("completed", "1201", "2026-12-01T11:00", "alice"),
      ev("moved", "1202", "2026-12-02T10:00", "chloe", ["3", "4"]),
      ev("completed", "1202", "2026-12-02T11:00", "chloe"),
      ev("moved", "1203", "2026-12-03T10:00", "hugo", ["3", "4"]),
      ev("completed", "1203", "2026-12-03T11:00", "hugo"),
      ev("created", "1204", "2026-12-04T09:00", "alice"),
      ...evs(4, "checklist_item_completed", "1204", "2026-12-04T10:00", "alice"),
    ],
    expected: { ...ZERO, facts: 8, cardsCreated: 1, cardsCompleted: 3, cardsMoved: 3, checklistItemsCompleted: 4, cardsTouched: 4 },
  },
];

/** La période vide rejouée 10 fois. */
export const EMPTY_PERIOD: DemoPeriod = DEMO_PERIODS.find((p) => p.id === "p03") as DemoPeriod;
