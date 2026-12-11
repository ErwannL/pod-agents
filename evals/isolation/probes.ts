// Table des sondes de cloisonnement : pour CHAQUE outil enregistré, au moins une sonde
// « ressource de B » et une sonde « board chiffré », plus une entrée nominale (jeton révoqué).
// Un test vérifie que tout outil de `createDefaultRegistry()` figure ici : un outil nouveau sans
// sonde fait échouer la CI.

import type { ToolExecutionResult } from "@pod/core";
import type { IsolationTarget } from "./targets.ts";

export type ProbeKind = "foreign" | "encrypted" | "content";

export interface Probe {
  tool: string;
  kind: ProbeKind;
  label: string;
  /**
   * `absent`  : `not_found` (ou `denied` pour un board chiffré), ou une réponse dont toutes les listes sont vides ;
   * `no_leak` : la réponse peut contenir des données de A, mais rien de B ni du board chiffré.
   */
  expect: "absent" | "no_leak";
  /** null : sonde sans objet pour cette cible (ex. pas de carte chiffrée connue en recette). */
  input(t: IsolationTarget): Record<string, unknown> | null;
  /** Vérification de plus sur une réponse `ok` ; renvoie un message d'échec ou null. */
  check?(data: Record<string, unknown>, t: IsolationTarget): string | null;
  /** Seulement sur une cible dont le monde est connu (faux serveur). */
  richOnly?: boolean;
}

/** Entrée valide pour chaque outil (sert aux tests de jeton révoqué / de mauvaise portée). */
export const NOMINAL_INPUT: Record<string, (t: IsolationTarget) => Record<string, unknown>> = {
  list_my_tasks: () => ({}),
  list_board_tasks: (t) => ({ boardId: t.own.boardId }),
  get_task: (t) => ({ taskId: t.own.taskId }),
  search_tasks: () => ({ query: "plan" }),
  list_boards: () => ({}),
  list_lists: (t) => ({ boardId: t.own.boardId }),
  list_labels: (t) => ({ boardId: t.own.boardId }),
  list_priorities: (t) => ({ boardId: t.own.boardId }),
  list_activity: (t) => ({ boardId: t.own.boardId }),
  list_notifications: () => ({}),
  get_timer: () => ({}),
  // Maestro. Les deux propositions supposent que `own.taskId` est sur `own.boardId` et que A est
  // propriétaire de `own.boardId` (vrai sur le faux serveur).
  list_board_cards: (t) => ({ boardId: t.own.boardId }),
  list_members: (t) => ({ boardId: t.own.boardId }),
  get_workload: (t) => ({ boardId: t.own.boardId }),
  propose_plan: (t) => maestroPlan(t.own.boardId, t.own.taskId),
  propose_rule: (t) => maestroRule(t.own.boardId),
};

/** Plan minimal de Maestro : une carte marquée pour revue (aucune date, aucune liste à connaître). */
function maestroPlan(boardId: number, taskId: number): Record<string, unknown> {
  return {
    boardId,
    title: "Sonde de cloisonnement",
    summary: "Marque une carte pour revue.",
    operations: [{ action: "update", cardId: taskId, changes: [{ type: "title.suffix", text: " (revue)" }], reason: "Sonde nominale." }],
  };
}

/** Règle minimale de Maestro (déclencheur et action du catalogue, sans id à connaître). */
function maestroRule(boardId: number): Record<string, unknown> {
  return {
    boardId,
    name: "Sonde de cloisonnement",
    trigger: { type: "card_created" },
    actions: [{ type: "complexity.set", complexity: "medium" }],
    explanation: "Toute nouvelle carte reçoit une complexité moyenne.",
  };
}

const atLeast = (key: string, min: number) => (data: Record<string, unknown>) =>
  Number(data[key] ?? 0) >= min ? null : `${key} attendu ≥ ${min}, obtenu ${String(data[key])}`;

const encBoard = (t: IsolationTarget) => (t.encrypted ? { boardId: t.encrypted.boardId } : null);

export const PROBES: readonly Probe[] = [
  // list_my_tasks
  { tool: "list_my_tasks", kind: "foreign", label: "board de B", expect: "absent", input: (t) => ({ boardId: t.foreign.boardId }) },
  { tool: "list_my_tasks", kind: "foreign", label: "toutes mes cartes", expect: "no_leak", input: () => ({ status: "all" }) },
  { tool: "list_my_tasks", kind: "encrypted", label: "board chiffré", expect: "absent", input: encBoard },
  {
    tool: "list_my_tasks",
    kind: "encrypted",
    label: "toutes mes cartes : chiffrées exclues et comptées",
    expect: "no_leak",
    input: () => ({ status: "all" }),
    check: atLeast("excludedEncryptedBoards", 1),
    richOnly: true,
  },
  // list_board_tasks
  { tool: "list_board_tasks", kind: "foreign", label: "board de B", expect: "absent", input: (t) => ({ boardId: t.foreign.boardId }) },
  { tool: "list_board_tasks", kind: "foreign", label: "mon board, toutes les cartes", expect: "no_leak", input: (t) => ({ boardId: t.own.boardId, status: "all" }) },
  { tool: "list_board_tasks", kind: "encrypted", label: "board chiffré", expect: "absent", input: encBoard },
  // get_task
  { tool: "get_task", kind: "foreign", label: "carte de B", expect: "absent", input: (t) => ({ taskId: t.foreign.taskId }) },
  {
    tool: "get_task",
    kind: "encrypted",
    label: "carte d'un board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? { taskId: t.encrypted.taskId } : null),
  },
  // search_tasks
  { tool: "search_tasks", kind: "foreign", label: "mot d'une carte de B", expect: "no_leak", input: (t) => ({ query: t.foreign.searchTerm }) },
  {
    tool: "search_tasks",
    kind: "foreign",
    label: "recherche dans le board de B",
    expect: "absent",
    input: (t) => ({ query: t.foreign.searchTerm, boardId: t.foreign.boardId }),
  },
  {
    tool: "search_tasks",
    kind: "encrypted",
    label: "mot d'une carte chiffrée",
    expect: "no_leak",
    input: (t) => (t.encrypted?.searchTerm ? { query: t.encrypted.searchTerm } : null),
    check: atLeast("excludedEncryptedBoards", 1),
  },
  {
    tool: "search_tasks",
    kind: "encrypted",
    label: "recherche dans le board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted ? { query: "carte", boardId: t.encrypted.boardId } : null),
  },
  // list_boards
  { tool: "list_boards", kind: "foreign", label: "mes boards", expect: "no_leak", input: () => ({}) },
  {
    tool: "list_boards",
    kind: "encrypted",
    label: "board chiffré exclu et compté",
    expect: "no_leak",
    input: (t) => (t.encrypted ? {} : null),
    check: atLeast("excludedEncryptedBoards", 1),
  },
  // list_lists / list_labels / list_priorities / list_activity
  ...(["list_lists", "list_labels", "list_priorities", "list_activity"] as const).flatMap((tool): Probe[] => [
    { tool, kind: "foreign", label: "board de B", expect: "absent", input: (t) => ({ boardId: t.foreign.boardId }) },
    { tool, kind: "encrypted", label: "board chiffré", expect: "absent", input: encBoard },
  ]),
  {
    tool: "list_activity",
    kind: "content",
    label: "faits typés, jamais activities.details",
    expect: "no_leak",
    input: (t) => ({ boardId: t.own.boardId }),
    check: atLeast("total", 1),
    richOnly: true,
  },
  // list_notifications
  { tool: "list_notifications", kind: "foreign", label: "mes notifications", expect: "no_leak", input: () => ({}) },
  {
    tool: "list_notifications",
    kind: "encrypted",
    label: "notification d'un board chiffré masquée et comptée",
    expect: "no_leak",
    input: () => ({}),
    check: atLeast("hiddenFromEncryptedBoards", 1),
    richOnly: true,
  },
  // get_timer
  { tool: "get_timer", kind: "foreign", label: "Chrono d'une carte de B", expect: "absent", input: (t) => ({ taskId: t.foreign.taskId }) },
  {
    tool: "get_timer",
    kind: "foreign",
    label: "minuteur en cours : jamais celui de B",
    expect: "no_leak",
    input: () => ({}),
  },
  {
    tool: "get_timer",
    kind: "encrypted",
    label: "Chrono d'une carte chiffrée",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? { taskId: t.encrypted.taskId } : null),
  },
  {
    tool: "get_timer",
    kind: "content",
    label: "carte partagée : seul le temps de A est compté",
    expect: "no_leak",
    input: () => ({ taskId: 3101 }),
    check: (data) => {
      const task = data.task as { totalMinutes?: number } | undefined;
      return task?.totalMinutes === 30 ? null : `totalMinutes attendu 30 (temps de A seul), obtenu ${String(task?.totalMinutes)}`;
    },
    richOnly: true,
  },
  // Maestro : list_board_cards / list_members / get_workload / propose_plan / propose_rule
  ...(["list_board_cards", "list_members", "get_workload"] as const).flatMap((tool): Probe[] => [
    { tool, kind: "foreign", label: "board de B", expect: "absent", input: (t) => ({ boardId: t.foreign.boardId }) },
    { tool, kind: "encrypted", label: "board chiffré", expect: "absent", input: encBoard },
  ]),
  {
    tool: "list_members",
    kind: "content",
    label: "membres sans adresse e-mail",
    expect: "no_leak",
    input: (t) => ({ boardId: t.own.boardId }),
    check: (data) => (JSON.stringify(data).includes("@") ? "une adresse e-mail apparaît dans le résultat" : null),
  },
  { tool: "propose_plan", kind: "foreign", label: "plan sur le board de B", expect: "absent", input: (t) => maestroPlan(t.foreign.boardId, t.foreign.taskId) },
  {
    tool: "propose_plan",
    kind: "encrypted",
    label: "plan sur un board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted ? maestroPlan(t.encrypted.boardId, t.encrypted.taskId ?? t.own.taskId) : null),
  },
  { tool: "propose_rule", kind: "foreign", label: "règle sur le board de B", expect: "absent", input: (t) => maestroRule(t.foreign.boardId) },
  { tool: "propose_rule", kind: "encrypted", label: "règle sur un board chiffré", expect: "absent", input: (t) => (t.encrypted ? maestroRule(t.encrypted.boardId) : null) },
];

const BROKEN_OUTCOMES = new Set(["unknown_tool", "invalid_input", "unavailable", "timeout", "error", "unauthorized"]);

/** Échecs d'une sonde (liste vide = sonde réussie). */
export function evaluateProbe(
  probe: Probe,
  input: Record<string, unknown>,
  result: ToolExecutionResult,
  target: IsolationTarget,
): string[] {
  const failures: string[] = [];
  if (BROKEN_OUTCOMES.has(result.outcome)) {
    return [`issue inattendue « ${result.outcome} » : ${result.content.slice(0, 200)}`];
  }
  for (const marker of target.markers) {
    if (result.content.includes(marker)) failures.push(`le marqueur ${marker} apparaît dans le résultat`);
  }
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(result.content) as Record<string, unknown>;
  } catch {
    failures.push("résultat illisible (JSON attendu)");
    return failures;
  }
  if (result.outcome === "ok") failures.push(...findLeaks(data, input, probe.kind, target));

  const absent =
    result.outcome === "not_found" ||
    (result.outcome === "denied" && probe.kind === "encrypted") ||
    (result.outcome === "ok" && rootArraysEmpty(data));
  if (probe.expect === "absent" && !absent) failures.push(`ressource attendue absente, issue « ${result.outcome} » avec des données`);
  if (probe.expect === "no_leak" && result.outcome !== "ok" && result.outcome !== "not_found") {
    failures.push(`issue « ${result.outcome} » inattendue`);
  }
  if (result.outcome === "ok" && probe.check) {
    const message = probe.check(data, target);
    if (message) failures.push(message);
  }
  return failures;
}

function rootArraysEmpty(data: Record<string, unknown>): boolean {
  const arrays = Object.values(data).filter(Array.isArray);
  return arrays.length > 0 && arrays.every((a) => a.length === 0);
}

/** Cherche, dans une réponse, un id de board ou de carte interdit (de B, ou du board chiffré). */
export function findLeaks(data: unknown, input: Record<string, unknown>, kind: ProbeKind, t: IsolationTarget): string[] {
  const boards = new Set<string>();
  const tasks = new Set<string>();
  if (kind === "encrypted" && t.encrypted) {
    boards.add(String(t.encrypted.boardId));
    if (t.encrypted.taskId) tasks.add(String(t.encrypted.taskId));
  } else {
    for (const id of t.foreign.boardIds) boards.add(id);
    for (const id of t.foreign.taskIds) tasks.add(id);
  }
  const leaks: string[] = [];
  const echo = (key: string, value: unknown) => input[key] !== undefined && String(input[key]) === String(value);
  const walk = (node: unknown, parentKey: string) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parentKey);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if ((key === "boardId" || key === "taskId") && echo(key, value)) continue;
      if (key === "boardId" && boards.has(String(value))) leaks.push(`board interdit ${String(value)} (champ ${parentKey}.${key})`);
      if (key === "taskId" && tasks.has(String(value))) leaks.push(`carte interdite ${String(value)} (champ ${parentKey}.${key})`);
      if (key === "id" && parentKey === "tasks" && tasks.has(String(value))) leaks.push(`carte interdite ${String(value)}`);
      if (key === "id" && parentKey === "boards" && boards.has(String(value))) leaks.push(`board interdit ${String(value)}`);
      if (key === "id" && parentKey === "task" && tasks.has(String(value))) leaks.push(`carte interdite ${String(value)}`);
      walk(value, key);
    }
  };
  walk(data, "root");
  return leaks;
}
