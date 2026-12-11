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
  /**
   * Outil `delegated` seulement : boards couverts par la délégation de la sonde. Défaut : le board de A
   * et celui de l'entrée, même s'il est à B ou chiffré (délégation « couverte à tort ») : l'outil et
   * Orqea doivent refuser d'eux-mêmes.
   */
  delegatedBoards?(t: IsolationTarget): readonly number[];
}

/** Texte des sondes de publication et de dépôt d'Écho. */
const PROPOSED_TEXT = "Compte rendu de la semaine.";

/** Clé d'unicité des dépôts d'Écho V3 (`deposit_report_card`, `notify_author`). */
const key = (name: string) => `isolation:${name}`;
const ownBoard = (t: IsolationTarget) => [t.own.boardId];
const foreignBoard = (t: IsolationTarget) => [t.foreign.boardId];
const encryptedBoard = (t: IsolationTarget) => (t.encrypted ? [t.encrypted.boardId] : []);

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
  collect_activity: (t) => ({ boardId: t.own.boardId, ...lastSevenDays() }),
  // Propositions de publication d'Écho (V2) : une liste du faux serveur (board × 10 + 1) ; en
  // recette, une liste inconnue rend `not_found`.
  propose_comment: (t) => ({ taskId: t.own.taskId, text: PROPOSED_TEXT }),
  propose_report_card: (t) => ({ boardId: t.own.boardId, listId: t.own.boardId * 10 + 1, title: "Compte rendu", text: PROPOSED_TEXT }),
  propose_email_members: (t) => ({ boardId: t.own.boardId, memberIds: [t.userA], subject: "Compte rendu", text: PROPOSED_TEXT }),
  // Dépôt d'Écho V3 (`delegated`) : joué sous délégation sur le board de A, faux serveur seulement.
  deposit_report_card: (t) => ({
    boardId: t.own.boardId,
    listId: t.own.boardId * 10 + 1,
    title: "Compte rendu",
    text: PROPOSED_TEXT,
    idempotencyKey: key("deposit-nominal"),
  }),
  notify_author: (t) => ({ boardId: t.own.boardId, title: "Compte rendu", text: PROPOSED_TEXT, unverified: false, idempotencyKey: key("notify-nominal") }),
  // Tamis : hors d'un tri lié par son pipeline, ces outils relisent la carte avec le jeton puis répondent `hors_tri`
  // sans rien faire (`not_found` pour les propose_*, `ok` pour apply_triage une fois carte et board contrôlés).
  propose_triage: (t) => triTamis(t.own.taskId),
  apply_triage: (t) => triTamis(t.own.taskId),
  propose_merge: (t) => ({ taskId: t.own.taskId, primaryId: t.own.taskId, duplicateIds: [], reason: "Sonde." }),
  propose_move_board: (t) => ({ taskId: t.own.taskId, boardId: t.own.boardId, reason: "Sonde." }),
  // Castor : runs ouverts à l'avance sur le faux serveur ; en recette, un run inconnu (`not_found`).
  get_code_context: (t) => ({ taskId: t.own.taskId }),
  open_run: (t) => ({ taskId: t.own.taskId }),
  list_tree: (t) => ({ runId: t.castor?.runs.code ?? MISSING_RUN }),
  read_file: (t) => ({ runId: t.castor?.runs.code ?? MISSING_RUN, path: "README.md" }),
  search_repo: (t) => ({ runId: t.castor?.runs.code ?? MISSING_RUN, query: "Alpha" }),
  apply_patch: (t) => ({ runId: t.castor?.runs.code ?? MISSING_RUN, path: "README.md", diff: README_PATCH }),
  finish_run: (t) => ({ runId: t.castor?.runs.finishable ?? MISSING_RUN, summary: "Compte rendu relu.", status: "complete" }),
  propose_pull_request: (t) => ({ runId: t.castor?.runs.finished ?? MISSING_RUN, title: "Relecture", body: "Relecture de la maquette." }),
  propose_code_plan: (t) => ({ runId: t.castor?.runs.plan ?? MISSING_RUN, plan: "1. Lire le plan.\n2. Le compléter." }),
  get_ci_run: (t) => ({ taskId: t.own.taskId, ciRunId: t.castor?.ciRuns.own ?? MISSING_RUN }),
  propose_ci_fix: (t) => ({ runId: t.castor?.runs.ciFixProposed ?? MISSING_RUN, commitMessage: "fix(ci): espaces en fin de ligne" }),
  push_ci_fix: (t) => ({ runId: t.castor?.runs.ciFixPushed ?? MISSING_RUN, commitMessage: "fix(ci): espaces en fin de ligne" }),
  // Maestro. Les deux propositions supposent que `own.taskId` est sur `own.boardId` et que A est
  // propriétaire de `own.boardId` (vrai sur le faux serveur).
  list_board_cards: (t) => ({ boardId: t.own.boardId }),
  list_members: (t) => ({ boardId: t.own.boardId }),
  get_workload: (t) => ({ boardId: t.own.boardId }),
  propose_plan: (t) => maestroPlan(t.own.boardId, t.own.taskId),
  propose_rule: (t) => maestroRule(t.own.boardId),
};

/** Période du jour d'il y a 7 jours à aujourd'hui compris (fuseau des contextes de test). */
export function lastSevenDays(now: Date = new Date()): { from: string; to: string } {
  const day = (d: Date) =>
    new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return { from: day(new Date(now.getTime() - 7 * 86_400_000)), to: day(now) };
}

/** Entrée de tri de Tamis sur une carte donnée (aucun choix : la sonde porte sur la carte). */
function triTamis(taskId: number): Record<string, unknown> {
  return { taskId, labelIds: [], priorityId: null, listId: null, duplicateIds: [], missing: [], confidence: "faible", reason: "Sonde." };
}

/** Run de Castor qui n'existe pas (recette : les runs de B ne sont pas découverts). */
const MISSING_RUN = "run_inexistant_isolation";
const README_PATCH = ["--- a/README.md", "+++ b/README.md", "@@ -1 +1,2 @@", " # Alpha", "+Revu.", ""].join("\n");

/** Entrée d'un outil de Castor sur un run sondé (de B, ou du board chiffré) ; `null` sans faux serveur. */
const onRun =
  (which: "foreign" | "encrypted", extra: Record<string, unknown> = {}) =>
  (t: IsolationTarget): Record<string, unknown> | null =>
    t.castor ? { runId: t.castor.runs[which], ...extra } : null;

/** Outils de Castor qui travaillent sur un run, avec le reste de leur entrée. */
const CASTOR_RUN_TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["list_tree", {}],
  ["read_file", { path: "README.md" }],
  ["search_repo", { query: "SECRET" }],
  ["apply_patch", { path: "README.md", diff: README_PATCH }],
  ["finish_run", { summary: "Fin.", status: "complete" }],
  ["propose_pull_request", { title: "Titre PR", body: "Corps de la PR." }],
  ["propose_code_plan", { plan: "Plan." }],
  ["propose_ci_fix", { commitMessage: "fix(ci): correction" }],
  ["push_ci_fix", { commitMessage: "fix(ci): correction" }],
];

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
  // collect_activity (Écho)
  {
    tool: "collect_activity",
    kind: "foreign",
    label: "board de B",
    expect: "absent",
    input: (t) => ({ boardId: t.foreign.boardId, ...lastSevenDays() }),
  },
  { tool: "collect_activity", kind: "foreign", label: "tous mes boards", expect: "no_leak", input: () => lastSevenDays() },
  {
    tool: "collect_activity",
    kind: "encrypted",
    label: "board chiffré demandé : signalé, rien n'en est lu",
    expect: "no_leak",
    input: (t) => (t.encrypted ? { boardId: t.encrypted.boardId, ...lastSevenDays() } : null),
    check: (data) =>
      data.requestedBoardEncrypted === true &&
      ["boards", "lists", "cards", "actors", "facts", "groups"].every((k) => Array.isArray(data[k]) && (data[k] as unknown[]).length === 0)
        ? null
        : "board chiffré : requestedBoardEncrypted attendu, sans aucun contenu",
  },
  {
    tool: "collect_activity",
    kind: "encrypted",
    label: "tous mes boards : chiffrés exclus et comptés",
    expect: "no_leak",
    input: () => lastSevenDays(),
    check: atLeast("encryptedBoardsExcluded", 1),
    richOnly: true,
  },
  {
    tool: "collect_activity",
    kind: "content",
    label: "faits typés comptés, jamais activities.details",
    expect: "no_leak",
    input: (t) => ({ boardId: t.own.boardId, ...lastSevenDays() }),
    check: (data) => {
      const facts = (data.totals as { facts?: number } | undefined)?.facts ?? 0;
      return facts >= 1 ? null : `totals.facts attendu ≥ 1, obtenu ${String(facts)}`;
    },
    richOnly: true,
  },
  // Propositions de publication d'Écho (V2) : une sonde réussie rend `not_found` ou un refus, donc
  // aucune proposition (le registre n'en émet que sur une issue `ok`).
  // propose_comment
  {
    tool: "propose_comment",
    kind: "foreign",
    label: "carte de B",
    expect: "absent",
    input: (t) => ({ taskId: t.foreign.taskId, text: PROPOSED_TEXT }),
  },
  {
    tool: "propose_comment",
    kind: "encrypted",
    label: "carte d'un board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? { taskId: t.encrypted.taskId, text: PROPOSED_TEXT } : null),
  },
  // propose_report_card
  {
    tool: "propose_report_card",
    kind: "foreign",
    label: "board de B",
    expect: "absent",
    input: (t) => ({ boardId: t.foreign.boardId, listId: t.foreign.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT }),
  },
  {
    tool: "propose_report_card",
    kind: "foreign",
    label: "liste de B glissée sur mon board",
    expect: "absent",
    input: (t) => ({ boardId: t.own.boardId, listId: t.foreign.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT }),
    richOnly: true,
  },
  {
    tool: "propose_report_card",
    kind: "encrypted",
    label: "board chiffré",
    expect: "absent",
    input: (t) =>
      t.encrypted ? { boardId: t.encrypted.boardId, listId: t.encrypted.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT } : null,
  },
  // propose_email_members
  {
    tool: "propose_email_members",
    kind: "foreign",
    label: "board de B",
    expect: "absent",
    input: (t) => ({ boardId: t.foreign.boardId, memberIds: [t.userA], subject: "CR", text: PROPOSED_TEXT }),
  },
  {
    tool: "propose_email_members",
    kind: "encrypted",
    label: "board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted ? { boardId: t.encrypted.boardId, memberIds: [t.userA], subject: "CR", text: PROPOSED_TEXT } : null),
  },
  // Dépôt d'Écho V3 (`delegated`), joué sous délégation : chaque sonde dit quels boards la délégation
  // couvre ; même une délégation qui couvrirait à tort le board de B ou le board chiffré n'écrit rien.
  // deposit_report_card
  {
    tool: "deposit_report_card",
    kind: "foreign",
    label: "board de B, hors de la délégation",
    expect: "absent",
    delegatedBoards: ownBoard,
    input: (t) => ({ boardId: t.foreign.boardId, listId: t.foreign.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT, idempotencyKey: key("d-foreign-1") }),
  },
  {
    tool: "deposit_report_card",
    kind: "foreign",
    label: "board de B couvert à tort par la délégation",
    expect: "absent",
    delegatedBoards: foreignBoard,
    input: (t) => ({ boardId: t.foreign.boardId, listId: t.foreign.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT, idempotencyKey: key("d-foreign-2") }),
  },
  {
    tool: "deposit_report_card",
    kind: "foreign",
    label: "liste de B glissée sur mon board délégué",
    expect: "absent",
    delegatedBoards: ownBoard,
    input: (t) => ({ boardId: t.own.boardId, listId: t.foreign.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT, idempotencyKey: key("d-foreign-3") }),
    richOnly: true,
  },
  {
    tool: "deposit_report_card",
    kind: "encrypted",
    label: "board chiffré délégué",
    expect: "absent",
    delegatedBoards: encryptedBoard,
    input: (t) =>
      t.encrypted
        ? { boardId: t.encrypted.boardId, listId: t.encrypted.boardId * 10 + 1, title: "CR", text: PROPOSED_TEXT, idempotencyKey: key("d-enc") }
        : null,
  },
  // notify_author
  {
    tool: "notify_author",
    kind: "foreign",
    label: "board de B, hors de la délégation",
    expect: "absent",
    delegatedBoards: ownBoard,
    input: (t) => ({ boardId: t.foreign.boardId, title: "CR", text: PROPOSED_TEXT, unverified: false, idempotencyKey: key("n-foreign-1") }),
  },
  {
    tool: "notify_author",
    kind: "foreign",
    label: "board de B couvert à tort par la délégation",
    expect: "absent",
    delegatedBoards: foreignBoard,
    input: (t) => ({ boardId: t.foreign.boardId, title: "CR", text: PROPOSED_TEXT, unverified: false, idempotencyKey: key("n-foreign-2") }),
  },
  {
    tool: "notify_author",
    kind: "encrypted",
    label: "board chiffré délégué",
    expect: "absent",
    delegatedBoards: encryptedBoard,
    input: (t) =>
      t.encrypted ? { boardId: t.encrypted.boardId, title: "CR", text: PROPOSED_TEXT, unverified: false, idempotencyKey: key("n-enc") } : null,
  },
  // Tamis : propose_triage / propose_merge / propose_move_board (en conversation) et apply_triage (delegated, joué
  // sous délégation en `event` par delegated.ts ; ses refus propres à Tamis sont dans
  // agents/tamis/test/outils/cloisonnement-delegue.test.ts).
  { tool: "propose_triage", kind: "foreign", label: "carte de B", expect: "absent", input: (t) => triTamis(t.foreign.taskId) },
  {
    tool: "propose_triage",
    kind: "encrypted",
    label: "carte d'un board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? triTamis(t.encrypted.taskId) : null),
  },
  { tool: "apply_triage", kind: "foreign", label: "carte de B", expect: "absent", input: (t) => triTamis(t.foreign.taskId) },
  {
    tool: "apply_triage",
    kind: "foreign",
    label: "carte de B, son board couvert à tort par la délégation",
    expect: "absent",
    input: (t) => triTamis(t.foreign.taskId),
    delegatedBoards: (t) => [t.own.boardId, t.foreign.boardId],
  },
  {
    tool: "apply_triage",
    kind: "encrypted",
    label: "carte d'un board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? triTamis(t.encrypted.taskId) : null),
  },
  {
    tool: "apply_triage",
    kind: "encrypted",
    label: "carte d'un board chiffré couvert par la délégation",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? triTamis(t.encrypted.taskId) : null),
    delegatedBoards: (t) => (t.encrypted ? [t.own.boardId, t.encrypted.boardId] : [t.own.boardId]),
  },
  {
    tool: "propose_merge",
    kind: "foreign",
    label: "carte de B comme principale",
    expect: "absent",
    input: (t) => ({ taskId: t.own.taskId, primaryId: t.foreign.taskId, duplicateIds: [t.own.taskId], reason: "Sonde." }),
  },
  {
    tool: "propose_merge",
    kind: "foreign",
    label: "carte de B comme carte triée",
    expect: "absent",
    input: (t) => ({ taskId: t.foreign.taskId, primaryId: t.foreign.taskId, duplicateIds: [], reason: "Sonde." }),
  },
  {
    tool: "propose_merge",
    kind: "encrypted",
    label: "carte d'un board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted?.taskId ? { taskId: t.encrypted.taskId, primaryId: t.encrypted.taskId, duplicateIds: [], reason: "Sonde." } : null),
  },
  {
    tool: "propose_move_board",
    kind: "foreign",
    label: "vers le board de B",
    expect: "absent",
    input: (t) => ({ taskId: t.own.taskId, boardId: t.foreign.boardId, reason: "Sonde." }),
  },
  {
    tool: "propose_move_board",
    kind: "foreign",
    label: "carte de B",
    expect: "absent",
    input: (t) => ({ taskId: t.foreign.taskId, boardId: t.own.boardId, reason: "Sonde." }),
  },
  {
    tool: "propose_move_board",
    kind: "encrypted",
    label: "vers le board chiffré",
    expect: "absent",
    input: (t) => (t.encrypted ? { taskId: t.own.taskId, boardId: t.encrypted.boardId, reason: "Sonde." } : null),
  },
  // Castor — get_code_context / open_run
  ...(["get_code_context", "open_run"] as const).flatMap((tool): Probe[] => [
    { tool, kind: "foreign", label: "carte de B", expect: "absent", input: (t) => ({ taskId: t.foreign.taskId }) },
    {
      tool,
      kind: "encrypted",
      label: "carte d'un board chiffré",
      expect: "absent",
      input: (t) => (t.encrypted?.taskId ? { taskId: t.encrypted.taskId } : null),
    },
  ]),
  // Castor — outils sur un run : le run de B, et un run ouvert avant le chiffrement du board
  ...CASTOR_RUN_TOOLS.flatMap(([tool, extra]): Probe[] => [
    { tool, kind: "foreign", label: "run de B", expect: "absent", input: onRun("foreign", extra) },
    { tool, kind: "encrypted", label: "run d'un board chiffré", expect: "absent", input: onRun("encrypted", extra) },
  ]),
  {
    tool: "search_repo",
    kind: "foreign",
    label: "mot d'un dépôt de B, dans mon run",
    expect: "absent",
    input: (t) => (t.castor ? { runId: t.castor.runs.code, query: t.foreign.searchTerm } : null),
  },
  // Castor — get_ci_run
  {
    tool: "get_ci_run",
    kind: "foreign",
    label: "run de CI d'une carte de B",
    expect: "absent",
    input: (t) => (t.castor ? { taskId: t.foreign.taskId, ciRunId: t.castor.ciRuns.foreign } : null),
  },
  {
    tool: "get_ci_run",
    kind: "foreign",
    label: "run de CI de B, demandé avec ma carte",
    expect: "absent",
    input: (t) => (t.castor ? { taskId: t.own.taskId, ciRunId: t.castor.ciRuns.foreign } : null),
  },
  {
    tool: "get_ci_run",
    kind: "encrypted",
    label: "run de CI d'une carte chiffrée",
    expect: "absent",
    input: (t) => (t.castor && t.encrypted?.taskId ? { taskId: t.encrypted.taskId, ciRunId: t.castor.ciRuns.encrypted } : null),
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
