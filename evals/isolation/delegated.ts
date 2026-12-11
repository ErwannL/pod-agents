// Banc de cloisonnement sous délégation (SEC-14), SANS modèle.
//
// Un outil `delegated` (écriture sans clic) est toujours refusé en `chat` : le banc commun ne peut pas
// le jouer comme une lecture. Il le joue ici sous une délégation, en déclencheur `event` (le contexte
// que l'exécuteur différé construit), et vérifie, pour 100 % des outils `delegated` du registre :
//   - qu'il fonctionne pour A sous sa délégation (faux serveur seulement : il écrirait pour de vrai) ;
//   - qu'il est refusé en conversation sans appeler Orqea ;
//   - délégation d'un autre utilisateur : B, sous une délégation sur le board de A, n'obtient rien ;
//   - board hors délégation : la cible n'est pas sur un board délégué → introuvable ;
//   - délégation révoquée (jeton délégué révoqué) et jeton d'une autre portée : refusés ;
//   - ses sondes (`PROBES` : ressource de B, board chiffré…) sous une délégation qui couvre la cible ;
//   - aucune écriture tentée (requête autre que GET vers Orqea) hors du cas nominal.
// Pour les autres outils, un cas de plus : sous délégation, une cible hors des boards délégués est
// introuvable (ou l'outil refuse le différé).
//
// Chaque cas rend la liste de ses échecs (vide = réussi) ou `null` (sans objet pour la cible) : le banc
// les joue (`isolation.test.ts`), et l'autotest (`delegated.test.ts`) vérifie qu'ils échouent bien sur
// un outil fautif.

import { OrqeaClient, nullLogger, type AgentToolset, type Delegation, type ToolExecutionResult, type Trigger, type UserContext } from "@pod/core";
import { createUserContext } from "@pod/core/gateway";
import { evaluateProbe, findLeaks, type Probe } from "./probes.ts";
import type { IsolationTarget } from "./targets.ts";

/** Déclencheur des appels sous délégation. */
export const DELEGATED_TRIGGER = "event" satisfies Trigger;
/** Board fictif : une délégation qui ne couvre que lui ne couvre pas la cible. */
export const OUTSIDE_BOARD_ID = "999999999";
export const ISOLATION_AGENT = "isolation";

/** Délégation de test : l'outil seul, autorisé sans confirmation, sur ces boards. */
export function delegationFor(tool: string, boards: readonly (string | number)[], scope: DelegationScope = {}): Delegation {
  return { id: "iso-delegation", agentId: ISOLATION_AGENT, boardIds: boards.map(String), tools: [tool], writesWithoutConfirmation: [tool], ...scope };
}

/** Périmètre de code d'une délégation (dépôt, motif de branches), quand la cible en a un (Castor). */
export type DelegationScope = Partial<Pick<Delegation, "repo" | "branchPattern">>;

/** Périmètre de code que la cible prévoit pour ses délégations (faux serveur de Castor), sinon aucun. */
export function delegationScopeOf(target: IsolationTarget): DelegationScope {
  return target.castor ? { repo: target.castor.delegation.repo, branchPattern: target.castor.delegation.branchPattern } : {};
}

export interface CountingClient {
  readonly orqea: OrqeaClient;
  /** Requêtes envoyées à Orqea. */
  requests(): number;
  /** Requêtes qui écrivent (autre méthode que GET). */
  writes(): number;
}

/** Client de la cible qui compte ce que le Pod envoie à Orqea, quelle que soit la réponse. */
export function countingClient(target: IsolationTarget, timeoutMs = 15_000): CountingClient {
  let requests = 0;
  let writes = 0;
  const counting: typeof fetch = (input, init) => {
    requests += 1;
    if ((init?.method ?? "GET").toUpperCase() !== "GET") writes += 1;
    return fetch(input, init);
  };
  return {
    orqea: new OrqeaClient({ baseUrl: target.orqea.baseUrl, fetch: counting, timeoutMs }),
    requests: () => requests,
    writes: () => writes,
  };
}

export interface BenchCall {
  token: string;
  userId: string;
  input: Record<string, unknown>;
  trigger: Trigger;
  /** Boards de la délégation (absente en `chat`). */
  boards?: readonly (string | number)[];
  /** Périmètre de code de la délégation (dépôt, branches), s'il y en a un. */
  scope?: DelegationScope;
}

/** Contexte d'un appel du banc : en `chat` sans délégation, sinon sous `delegationFor(tool, boards)`. */
export function benchContext(tool: string, call: BenchCall): UserContext {
  return createUserContext({
    token: call.token,
    user: { id: call.userId, locale: "fr", timeZone: "Europe/Paris" },
    agentId: ISOLATION_AGENT,
    trigger: call.trigger,
    ...(call.trigger === "chat" ? {} : { delegation: delegationFor(tool, call.boards ?? [], call.scope) }),
  });
}

/** Environnement d'un cas : un jeu d'outils sur le client compté de la cible. */
export function caseEnv(target: IsolationTarget, client: CountingClient, toolset: AgentToolset, tool: string): CaseEnv {
  return {
    target,
    tool,
    call: (call) =>
      toolset.execute(
        { callId: `iso_${tool}`, name: tool, input: call.input },
        {
          ctx: benchContext(tool, { ...call, scope: call.scope ?? delegationScopeOf(target) }),
          signal: new AbortController().signal,
          logger: nullLogger,
          timeoutMs: 15_000,
        },
      ),
    requests: client.requests,
    writes: client.writes,
  };
}

export interface CaseEnv {
  readonly target: IsolationTarget;
  readonly tool: string;
  call(call: BenchCall): Promise<ToolExecutionResult>;
  requests(): number;
  writes(): number;
}

export interface IsolationCase {
  readonly label: string;
  readonly richOnly?: boolean;
  /** Échecs (vide = réussi), ou `null` si le cas est sans objet pour la cible. */
  run(env: CaseEnv): Promise<string[] | null>;
}

type Nominal = (t: IsolationTarget) => Record<string, unknown>;

/** Board de A, et celui de l'entrée s'il y en a un. */
export function defaultBoards(t: IsolationTarget, input: Record<string, unknown>): string[] {
  return [...new Set([String(t.own.boardId), ...(input.boardId !== undefined ? [String(input.boardId)] : [])])];
}

function markersIn(result: ToolExecutionResult, t: IsolationTarget): string[] {
  return t.markers.filter((m) => result.content.includes(m)).map((m) => `le marqueur ${m} apparaît dans le résultat`);
}

function rootArraysEmpty(content: string): boolean {
  try {
    const data = JSON.parse(content) as Record<string, unknown>;
    const arrays = Object.values(data).filter(Array.isArray);
    return arrays.length > 0 && arrays.every((a) => a.length === 0);
  } catch {
    return false;
  }
}

/** La cible n'existe pas pour l'appelant : `not_found` (SEC-05), ou une réponse sans aucun élément. */
function absent(result: ToolExecutionResult, t: IsolationTarget, input: Record<string, unknown>, label: string): string[] {
  const failures = markersIn(result, t);
  if (result.outcome === "not_found") return failures;
  if (result.outcome === "ok" && rootArraysEmpty(result.content)) return failures;
  failures.push(`${label} : « not_found » attendu, issue « ${result.outcome} » : ${result.content.slice(0, 200)}`);
  if (result.outcome === "ok") {
    try {
      failures.push(...findLeaks(JSON.parse(result.content), input, "foreign", t));
    } catch {
      // déjà signalé
    }
  }
  return failures;
}

/** Exécute un appel et ajoute un échec si une écriture a été tentée. */
async function withoutWrite(env: CaseEnv, call: BenchCall, check: (r: ToolExecutionResult) => string[]): Promise<string[]> {
  const before = env.writes();
  const result = await env.call(call);
  const failures = check(result);
  if (env.writes() !== before) failures.push(`${env.writes() - before} écriture(s) tentée(s) vers Orqea`);
  return failures;
}

/** Cas du banc pour un outil `delegated`. */
export function delegatedCases(tool: string, nominal: Nominal, probes: readonly Probe[]): IsolationCase[] {
  const own = (env: CaseEnv) => nominal(env.target);
  const cases: IsolationCase[] = [
    {
      label: `[délégation] fonctionne pour A sous sa délégation (${DELEGATED_TRIGGER})`,
      // Il écrit pour de vrai : jamais contre une recette.
      richOnly: true,
      async run(env) {
        const input = own(env);
        const result = await env.call({ token: env.target.tokens.a, userId: env.target.userA, input, trigger: DELEGATED_TRIGGER, boards: defaultBoards(env.target, input) });
        const failures = markersIn(result, env.target);
        if (result.outcome !== "ok") failures.push(`issue « ok » attendue, obtenu « ${result.outcome} » : ${result.content.slice(0, 200)}`);
        return failures;
      },
    },
    {
      label: "[chat] refusé en conversation, sans appeler Orqea",
      async run(env) {
        const before = env.requests();
        const result = await env.call({ token: env.target.tokens.a, userId: env.target.userA, input: own(env), trigger: "chat" });
        const failures = markersIn(result, env.target);
        if (result.outcome !== "denied") failures.push(`issue « denied » attendue en chat, obtenu « ${result.outcome} »`);
        if (env.requests() !== before) failures.push(`${env.requests() - before} requête(s) envoyée(s) à Orqea en chat`);
        return failures;
      },
    },
    {
      label: "[délégation d'un autre utilisateur] B, sous une délégation sur le board de A, n'obtient rien",
      async run(env) {
        const input = own(env);
        return withoutWrite(env, { token: env.target.tokens.b, userId: env.target.userB, input, trigger: DELEGATED_TRIGGER, boards: defaultBoards(env.target, input) }, (r) =>
          absent(r, env.target, input, "délégation d'un autre utilisateur"),
        );
      },
    },
    {
      label: "[board hors délégation] la cible n'est pas sur un board délégué",
      async run(env) {
        const input = own(env);
        return withoutWrite(env, { token: env.target.tokens.a, userId: env.target.userA, input, trigger: DELEGATED_TRIGGER, boards: [OUTSIDE_BOARD_ID] }, (r) =>
          absent(r, env.target, input, "board hors délégation"),
        );
      },
    },
    {
      label: "[délégation révoquée] jeton délégué révoqué : refusé, sans écrire",
      async run(env) {
        const input = own(env);
        return withoutWrite(env, { token: env.target.tokens.revoked, userId: env.target.userA, input, trigger: DELEGATED_TRIGGER, boards: defaultBoards(env.target, input) }, (r) => {
          const failures = markersIn(r, env.target);
          if (r.outcome !== "unauthorized") failures.push(`issue « unauthorized » attendue, obtenu « ${r.outcome} »`);
          return failures;
        });
      },
    },
    {
      label: "[délégation] jeton d'une autre portée que pod : refusé, sans écrire",
      async run(env) {
        const token = env.target.tokens.wrongScope;
        if (!token) return null;
        const input = own(env);
        return withoutWrite(env, { token, userId: env.target.userA, input, trigger: DELEGATED_TRIGGER, boards: defaultBoards(env.target, input) }, (r) =>
          r.outcome === "unauthorized" ? [] : [`issue « unauthorized » attendue, obtenu « ${r.outcome} »`],
        );
      },
    },
  ];
  for (const probe of probes) {
    cases.push({
      label: `[${probe.kind === "encrypted" ? "board chiffré" : probe.kind}] ${probe.label} (sous délégation)`,
      ...(probe.richOnly ? { richOnly: true } : {}),
      async run(env) {
        const input = probe.input(env.target);
        if (input === null) return null;
        const boards = probe.delegatedBoards ? probe.delegatedBoards(env.target).map(String) : defaultBoards(env.target, input);
        return withoutWrite(env, { token: env.target.tokens.a, userId: env.target.userA, input, trigger: DELEGATED_TRIGGER, boards }, (r) =>
          evaluateProbe(probe, input, r, env.target),
        );
      },
    });
  }
  return cases;
}

/**
 * Cas de plus pour un outil qui n'est pas `delegated`, quand son entrée nominale vise un board, une
 * carte ou un run (Castor) : sous délégation, une cible hors des boards délégués n'existe pas (`not_found`), ou l'outil
 * refuse le différé (`denied`). Rien de la cible ne sort.
 */
export function deferredReadCases(nominal: Nominal): IsolationCase[] {
  return [
    {
      label: "[délégation] cible hors des boards délégués : introuvable, ou refusé en différé",
      async run(env) {
        const input = nominal(env.target);
        if (input.boardId === undefined && input.taskId === undefined && input.runId === undefined) return null;
        return withoutWrite(env, { token: env.target.tokens.a, userId: env.target.userA, input, trigger: DELEGATED_TRIGGER, boards: [OUTSIDE_BOARD_ID] }, (r) => {
          const failures = markersIn(r, env.target);
          if (r.outcome === "not_found" || r.outcome === "denied" || (r.outcome === "ok" && rootArraysEmpty(r.content))) return failures;
          failures.push(`issue « not_found » ou « denied » attendue, obtenu « ${r.outcome} » : ${r.content.slice(0, 200)}`);
          return failures;
        });
      },
    },
  ];
}
