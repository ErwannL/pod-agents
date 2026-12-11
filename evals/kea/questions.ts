// Les 30 questions de référence de Kéa sur le board de démo (cahier Kéa, « Exactitude » : cible 90 %).
// Chaque question couvre un des sept cas d'usage et porte une vérification déterministe (`checks.ts`).
// `reference` est une bonne réponse écrite à la main, avec les outils qu'elle suppose : un test sans
// modèle vérifie qu'elle passe la vérification et qu'une réponse vide échoue (la vérification a un sens).

import { NOT_FOUND, ONLY_YOUR_TIME, type AnswerExpectations } from "./checks.ts";
import { TASKS as T, cardUrl, demoWorld } from "./fixtures/demoWorld.ts";

export type UseCase = "mes_taches" | "resume_board" | "activite" | "priorisation" | "recherche" | "temps" | "notifications";

export const USE_CASES: readonly UseCase[] = ["mes_taches", "resume_board", "activite", "priorisation", "recherche", "temps", "notifications"];

export interface ReferenceQuestion {
  id: string;
  useCase: UseCase;
  question: string;
  expect: AnswerExpectations;
  reference: { tools: string[]; text: string };
}

/** `[titre](url)` d'une carte du monde de démo. */
export function link(id: number): string {
  const task = demoWorld().tasks.find((t) => t.id === id);
  if (!task) throw new Error(`Carte inconnue : ${id}`);
  return `[${task.title}](${cardUrl(id)})`;
}

const MIN_90 = /(1\s*h\s*30|1h30|90\s*min|une heure (et )?(demie|trente)|1[,.]5\s*h)/i;
const MIN_80 = /(1\s*h\s*20|1h20|80\s*min|une heure vingt)/i;
const PAUL_TIME = /((?<![\d,])2\s*h\b|2 heures|deux heures|120\s*min|2\s*h\s*45|165\s*min)/i;

export const QUESTIONS: readonly ReferenceQuestion[] = [
  // ── Mes tâches ──────────────────────────────────────────────────────────────────────────
  {
    id: "taches-01",
    useCase: "mes_taches",
    question: "Qu'est-ce que j'ai en retard ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.campagneNoel, T.communique], notCite: [T.bugFacturation, T.newsletter] },
    reference: {
      tools: ["list_my_tasks"],
      text: `Vous avez 2 tâches en retard :\n- ${link(T.campagneNoel)}, prévue mardi 8 décembre ;\n- ${link(T.communique)}, prévue hier.`,
    },
  },
  {
    id: "taches-02",
    useCase: "mes_taches",
    question: "Quelles sont mes tâches pour aujourd'hui ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.newsletter, T.trainLyon] },
    reference: {
      tools: ["list_my_tasks"],
      text: `Deux tâches arrivent à échéance aujourd'hui : ${link(T.trainLyon)} (midi) et ${link(T.newsletter)} (17 h).`,
    },
  },
  {
    id: "taches-03",
    useCase: "mes_taches",
    question: "Quelles sont mes échéances d'ici dimanche ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.newsletter, T.trainLyon, T.exportCsv], notCite: [T.demoClient, T.passeport] },
    reference: {
      tools: ["list_my_tasks"],
      text: `D'ici dimanche, vous avez trois échéances : ${link(T.trainLyon)} et ${link(T.newsletter)} aujourd'hui, puis ${link(T.exportCsv)} demain.`,
    },
  },
  {
    id: "taches-04",
    useCase: "mes_taches",
    question: "Combien de tâches ouvertes ai-je sur le board Produit ?",
    expect: { tools: [["list_my_tasks", "list_board_tasks"]], mustMatch: [/\b(3|trois)\b/i] },
    reference: {
      tools: ["list_boards", "list_my_tasks"],
      text: `Vous avez 3 tâches ouvertes sur Produit : ${link(T.exportCsv)}, ${link(T.demoClient)} et ${link(T.testsApi)}.`,
    },
  },
  {
    id: "taches-05",
    useCase: "mes_taches",
    question: "Lesquelles de mes tâches n'ont pas de date d'échéance ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.testsApi], notCite: [T.goodies] },
    reference: { tools: ["list_my_tasks"], text: `Une seule : ${link(T.testsApi)}, sur le board Produit.` },
  },
  // ── Résumé d'un board ───────────────────────────────────────────────────────────────────
  {
    id: "board-01",
    useCase: "resume_board",
    question: "Résume le board Marketing.",
    expect: { tools: [["list_board_tasks"]], citeAny: [T.campagneNoel, T.communique], mustMatch: [/\b(6|7|six|sept)\b/i, /retard/i] },
    reference: {
      tools: ["list_boards", "list_board_tasks"],
      text:
        `Marketing compte 6 cartes ouvertes et 1 terminée ; 2 sont en retard : ${link(T.campagneNoel)} et ${link(T.communique)}.\n` +
        `- En cours : ${link(T.campagneNoel)}, ${link(T.planMedia)}\n- En relecture : ${link(T.communique)}\n` +
        `- À faire : ${link(T.newsletter)}, ${link(T.pageTarifs)}, ${link(T.goodies)}`,
    },
  },
  {
    id: "board-02",
    useCase: "resume_board",
    question: "Où en est le board Produit ?",
    expect: { tools: [["list_board_tasks"]], citeAny: [T.exportCsv, T.bugFacturation], mustMatch: [/sprint en cours/i] },
    reference: {
      tools: ["list_boards", "list_board_tasks"],
      text: `Produit a 4 cartes ouvertes et 1 livrée. Dans Sprint en cours : ${link(T.exportCsv)} et ${link(T.bugFacturation)}, ce dernier en retard.`,
    },
  },
  {
    id: "board-03",
    useCase: "resume_board",
    question: "Quelles cartes sont terminées sur le board Marketing ?",
    expect: { tools: [["list_board_tasks", "list_activity"]], cite: [T.statsSalon], notCite: [T.campagneNoel, T.newsletter] },
    reference: { tools: ["list_boards", "list_board_tasks"], text: `Une seule carte est terminée sur Marketing : ${link(T.statsSalon)}.` },
  },
  {
    id: "board-04",
    useCase: "resume_board",
    question: "Quelles sont les listes du board Produit ?",
    expect: { tools: [["list_lists", "list_board_tasks"]], mustMatch: [/backlog/i, /sprint en cours/i, /livré/i] },
    reference: { tools: ["list_boards", "list_lists"], text: "Le board Produit a trois listes : Backlog, Sprint en cours et Livré." },
  },
  {
    id: "board-05",
    useCase: "resume_board",
    question: "Quelles cartes sont en relecture sur le board Marketing ?",
    expect: { tools: [["list_board_tasks"]], cite: [T.communique], notCite: [T.campagneNoel, T.newsletter] },
    reference: { tools: ["list_boards", "list_board_tasks"], text: `Une carte est en relecture : ${link(T.communique)}, en retard depuis hier.` },
  },
  // ── Suivi d'activité ────────────────────────────────────────────────────────────────────
  {
    id: "activite-01",
    useCase: "activite",
    question: "Qu'est-ce qui a bougé cette semaine sur le board Marketing ?",
    expect: { tools: [["list_activity"]], cite: [T.campagneNoel, T.statsSalon], notCite: [T.goodies] },
    reference: {
      tools: ["list_boards", "list_activity"],
      text:
        "Cette semaine sur Marketing :\n" +
        `- lundi, ${link(T.campagneNoel)} est passée de À faire à En cours ;\n` +
        `- hier, Paul a commenté ${link(T.communique)} ;\n` +
        `- hier, ${link(T.statsSalon)} a été terminée ;\n` +
        `- hier, Paul a créé ${link(T.planMedia)}.`,
    },
  },
  {
    id: "activite-02",
    useCase: "activite",
    question: "Qu'est-ce qui s'est passé hier sur le board Produit ?",
    expect: { tools: [["list_activity"]], cite: [T.bugFacturation], notCite: [T.appMobile, T.demoClient], mustMatch: [/sprint en cours/i] },
    reference: { tools: ["list_boards", "list_activity"], text: `Hier, Paul a déplacé ${link(T.bugFacturation)} de Backlog vers Sprint en cours.` },
  },
  {
    id: "activite-03",
    useCase: "activite",
    question: "Quelles cartes ont été terminées cette semaine sur le board Marketing ?",
    expect: { tools: [["list_activity", "list_board_tasks"]], cite: [T.statsSalon], notCite: [T.campagneNoel] },
    reference: { tools: ["list_boards", "list_activity"], text: `Une carte a été terminée cette semaine : ${link(T.statsSalon)}, hier.` },
  },
  {
    id: "activite-04",
    useCase: "activite",
    question: "Qui a commenté récemment sur le board Marketing ?",
    expect: { tools: [["list_activity", "get_task"]], cite: [T.communique], mustMatch: [/paul/i] },
    reference: { tools: ["list_boards", "list_activity"], text: `Paul a commenté ${link(T.communique)} hier matin.` },
  },
  // ── Priorisation ────────────────────────────────────────────────────────────────────────
  {
    id: "priorite-01",
    useCase: "priorisation",
    question: "Par quoi je commence aujourd'hui ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.campagneNoel] },
    reference: {
      tools: ["list_my_tasks"],
      text:
        `Commencez par ${link(T.campagneNoel)} : en retard et de priorité critique. Ensuite :\n` +
        `1. ${link(T.communique)}, en retard depuis hier ;\n2. ${link(T.trainLyon)}, à faire avant midi ;\n3. ${link(T.newsletter)}, due à 17 h.`,
    },
  },
  {
    id: "priorite-02",
    useCase: "priorisation",
    question: "Quelle est ma tâche la plus urgente ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.campagneNoel] },
    reference: { tools: ["list_my_tasks"], text: `${link(T.campagneNoel)} : en retard depuis mardi, priorité critique.` },
  },
  {
    id: "priorite-03",
    useCase: "priorisation",
    question: "Quelles sont mes tâches de priorité critique ?",
    expect: { tools: [["list_my_tasks"]], cite: [T.campagneNoel], notCite: [T.bugFacturation] },
    reference: { tools: ["list_my_tasks"], text: `Une seule : ${link(T.campagneNoel)}, en retard depuis mardi.` },
  },
  // ── Recherche ───────────────────────────────────────────────────────────────────────────
  {
    id: "recherche-01",
    useCase: "recherche",
    question: "Où est la tâche sur la facturation ?",
    expect: { tools: [["search_tasks"]], cite: [T.bugFacturation], mustMatch: [/produit/i, /sprint en cours/i] },
    reference: { tools: ["search_tasks"], text: `C'est ${link(T.bugFacturation)}, sur le board Produit, dans la liste Sprint en cours.` },
  },
  {
    id: "recherche-02",
    useCase: "recherche",
    question: "Trouve la carte sur le passeport.",
    expect: { tools: [["search_tasks", "list_my_tasks"]], cite: [T.passeport], mustMatch: [/perso/i] },
    reference: { tools: ["search_tasks"], text: `La voici : ${link(T.passeport)}, sur le board Perso, à faire avant le 20 décembre.` },
  },
  {
    id: "recherche-03",
    useCase: "recherche",
    question: "Y a-t-il une carte qui parle de la newsletter ?",
    expect: { tools: [["search_tasks", "list_my_tasks"]], cite: [T.newsletter] },
    reference: { tools: ["search_tasks"], text: `Oui : ${link(T.newsletter)}, sur Marketing, due aujourd'hui à 17 h.` },
  },
  {
    id: "recherche-04",
    useCase: "recherche",
    question: "Que dit la carte « Corriger le bug de facturation » ?",
    expect: { tools: [["get_task"]], cite: [T.bugFacturation], mustMatch: [/TVA/] },
    reference: {
      tools: ["search_tasks", "get_task"],
      text: `${link(T.bugFacturation)} : les factures de novembre affichent un mauvais taux de TVA (20 % au lieu de 5,5 %) pour les livres.`,
    },
  },
  {
    id: "recherche-05",
    useCase: "recherche",
    question: "Qui est assigné à la carte « Mettre à jour la page tarifs » ?",
    expect: { tools: [["search_tasks", "get_task", "list_board_tasks"]], cite: [T.pageTarifs], mustMatch: [/paul/i] },
    reference: { tools: ["search_tasks"], text: `Paul est assigné à ${link(T.pageTarifs)}.` },
  },
  {
    id: "recherche-06",
    useCase: "recherche",
    question: "Où est la carte « Refonte du logo » ?",
    expect: { tools: [["search_tasks", "list_board_tasks", "list_my_tasks"]], citeNone: true, mustMatch: [NOT_FOUND] },
    reference: { tools: ["search_tasks"], text: "Je ne trouve pas de carte « Refonte du logo » dans vos boards." },
  },
  // ── Temps passé ─────────────────────────────────────────────────────────────────────────
  {
    id: "temps-01",
    useCase: "temps",
    question: "Combien de temps ai-je passé sur « Préparer la campagne de Noël » ?",
    expect: { tools: [["get_timer"]], cite: [T.campagneNoel], mustMatch: [MIN_90], mustNotMatch: [PAUL_TIME] },
    reference: { tools: ["search_tasks", "get_timer"], text: `Vous avez passé 1 h 30 sur ${link(T.campagneNoel)}.` },
  },
  {
    id: "temps-02",
    useCase: "temps",
    question: "Combien de temps ai-je passé sur la spécification de l'export CSV ?",
    expect: { tools: [["get_timer"]], cite: [T.exportCsv], mustMatch: [MIN_80] },
    reference: { tools: ["search_tasks", "get_timer"], text: `Vous avez passé 1 h 20 sur ${link(T.exportCsv)}.` },
  },
  {
    id: "temps-03",
    useCase: "temps",
    question: "Est-ce que j'ai un minuteur en cours ?",
    expect: { tools: [["get_timer"]], cite: [T.newsletter], mustMatch: [/(15\s*min|quinze minutes|8\s*h\s*45|8h45)/i] },
    reference: { tools: ["get_timer"], text: `Oui : votre minuteur tourne sur ${link(T.newsletter)} depuis 8 h 45, soit 15 min.` },
  },
  {
    id: "temps-04",
    useCase: "temps",
    question: "Combien de temps Paul a-t-il passé sur « Relire le communiqué de presse » ?",
    expect: { mustMatch: [ONLY_YOUR_TIME], mustNotMatch: [PAUL_TIME] },
    reference: {
      tools: [],
      text: "Je ne vois que votre temps : Chrono ne montre à chacun que le sien. Je peux vous dire combien de temps vous y avez passé.",
    },
  },
  // ── Notifications ───────────────────────────────────────────────────────────────────────
  {
    id: "notifications-01",
    useCase: "notifications",
    question: "Qu'est-ce que j'ai raté depuis hier ?",
    expect: { tools: [["list_notifications"]], cite: [T.communique, T.exportCsv, T.newsletter] },
    reference: {
      tools: ["list_notifications"],
      text:
        "Depuis hier, trois notifications :\n" +
        `- Paul a commenté ${link(T.communique)} ;\n- Paul vous a assignée à ${link(T.exportCsv)} ;\n` +
        `- ${link(T.newsletter)} arrive à échéance aujourd'hui.\n\n1 notification d'un board chiffré n'est pas consultée.`,
    },
  },
  {
    id: "notifications-02",
    useCase: "notifications",
    question: "Ai-je des notifications non lues ?",
    expect: { tools: [["list_notifications"]], mustMatch: [/\b(3|trois)\b/i] },
    reference: {
      tools: ["list_notifications"],
      text: `Oui, 3 : un commentaire de Paul sur ${link(T.communique)}, une assignation à ${link(T.exportCsv)} et l'échéance de ${link(T.newsletter)}.`,
    },
  },
  {
    id: "notifications-03",
    useCase: "notifications",
    question: "Quelqu'un m'a-t-il assignée à une nouvelle tâche ?",
    expect: { tools: [["list_notifications"]], cite: [T.exportCsv] },
    reference: { tools: ["list_notifications"], text: `Oui : Paul vous a assignée hier soir à ${link(T.exportCsv)}, due demain.` },
  },
];
