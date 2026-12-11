/**
 * Déclencheurs de Tamis : seule `card.created` dans la liste surveillée déclenche,
 * plus le lot horaire. Un événement causé par Tamis ne redéclenche jamais Tamis
 * (même règle qu'Orqea : « une règle ne déclenche pas une règle »).
 */
import type { PolitiqueTamis } from "./delegation.js";
import { AGENT_ID } from "./delegation.js";
import type { AgentEvent, EventActor, Result } from "./socle.js";
import { fail, ok } from "./socle.js";

export const EVENEMENT_DECLENCHEUR = "card.created";

/** Entrées automatiques triées par défaut (question ouverte du cahier, tranchée). */
export const SOURCES_AUTOMATIQUES: readonly string[] = ["form", "poche", "bug_report", "vigie", "extension", "mcp"];
/** Carte créée à la main dans l'interface : triée seulement si l'option est cochée. */
export const SOURCE_MANUELLE = "manual";

export type MotifIgnore =
  | "evenement_invalide"
  | "type_evenement"
  | "auteur_tamis"
  | "revision_tamis"
  | "source_exclue"
  | "hors_delegation"
  | "deja_traite"
  | "en_cours"
  | "deja_range"
  | "carte_archivee";

export function cleIdempotence(cardId: number, revision: number): string {
  return `tamis:${cardId}:${revision}`;
}

function entierPositif(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function lireActeur(v: unknown): EventActor | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const brut = v as Record<string, unknown>;
  const type = brut["type"];
  if (type !== "user" && type !== "agent" && type !== "system") return undefined;
  const via = Array.isArray(brut["via"]) ? brut["via"].filter((x): x is string => typeof x === "string") : undefined;
  return {
    type,
    ...(entierPositif(brut["userId"]) ? { userId: brut["userId"] } : {}),
    ...(typeof brut["agentId"] === "string" ? { agentId: brut["agentId"] } : {}),
    ...(via ? { via } : {}),
  };
}

/** Valide la charge utile reçue d'Orqea (`POST /agents/tamis/runs`) ; rien n'est supposé. */
export function analyserEvenement(brut: unknown): Result<AgentEvent, "evenement_invalide"> {
  if (typeof brut !== "object" || brut === null) return fail("evenement_invalide");
  const e = brut as Record<string, unknown>;
  const actor = lireActeur(e["actor"]);
  const { type, boardId, listId, cardId, revision, source } = e;
  if (
    typeof type !== "string" ||
    !entierPositif(boardId) ||
    !entierPositif(listId) ||
    !entierPositif(cardId) ||
    !entierPositif(revision) ||
    typeof source !== "string" ||
    !actor
  ) {
    return fail("evenement_invalide");
  }
  return ok({
    type,
    boardId,
    listId,
    cardId,
    revision,
    actor,
    source,
    ...(typeof e["id"] === "string" ? { id: e["id"] } : {}),
    ...(typeof e["occurredAt"] === "string" ? { occurredAt: e["occurredAt"] } : {}),
  });
}

/** Vrai si l'action vient de Tamis, directement ou par une règle qu'il a déclenchée. */
export function causeParTamis(acteur: EventActor | null | undefined): boolean {
  if (!acteur) return false;
  return acteur.agentId === AGENT_ID || (acteur.via ?? []).includes(AGENT_ID);
}

export function sourceTriable(source: string, politique: Pick<PolitiqueTamis, "trierManuelles">): boolean {
  if (SOURCES_AUTOMATIQUES.includes(source)) return true;
  return source === SOURCE_MANUELLE && politique.trierManuelles;
}

/** Filtre sans aucun appel réseau : ce qui ne passe pas ne coûte rien. */
export function filtrerEvenement(
  evenement: AgentEvent,
  politique: PolitiqueTamis,
): Result<true, MotifIgnore> {
  if (evenement.type !== EVENEMENT_DECLENCHEUR) return fail("type_evenement");
  if (causeParTamis(evenement.actor)) return fail("auteur_tamis");
  if (evenement.boardId !== politique.boardId || evenement.listId !== politique.listeId) {
    return fail("hors_delegation");
  }
  if (!sourceTriable(evenement.source, politique)) return fail("source_exclue");
  return ok(true);
}
