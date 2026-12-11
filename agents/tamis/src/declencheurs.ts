/**
 * Déclencheurs de Tamis : seule `card.created` dans la liste surveillée déclenche,
 * plus le lot horaire. Une action causée par Tamis ne redéclenche jamais Tamis
 * (même règle qu'Orqea : « une règle ne déclenche pas une règle ») :
 * - Tamis ne crée jamais de carte, et ne réagit qu'à `card.created` ;
 * - une carte créée par une règle ou un agent (source `rule`, `agent`…) n'est jamais
 *   triée : seules les sources de la liste blanche passent ;
 * - une révision produite par Tamis est notée et ignorée, quel que soit l'événement ;
 * - au rattrapage, une carte dont l'auteur (`created_by` d'Orqea) passe par Tamis est
 *   écartée. L'événement du socle (`DeferredEvent`) ne porte pas encore cette chaîne causale
 *   (voir `socle.ts`).
 */
import { tamis } from "@pod/tools";
import type { PolitiqueTamis } from "./delegation.ts";
import { AGENT_ID } from "./delegation.ts";
import type { EvenementCarte } from "./socle.ts";

type Result<T, E extends string = string> = tamis.Result<T, E>;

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

/** Vrai si l'action vient de Tamis, directement ou par une règle qu'il a déclenchée (`created_by` d'Orqea). */
export function causeParTamis(acteur: tamis.ActeurOrqea | null | undefined): boolean {
  if (!acteur) return false;
  return acteur.agentId === AGENT_ID || (acteur.via ?? []).includes(AGENT_ID);
}

export function sourceTriable(source: string, politique: Pick<PolitiqueTamis, "trierManuelles">): boolean {
  if (SOURCES_AUTOMATIQUES.includes(source)) return true;
  return source === SOURCE_MANUELLE && politique.trierManuelles;
}

/** Filtre sans aucun appel réseau : ce qui ne passe pas ne coûte rien. */
export function filtrerEvenement(evenement: EvenementCarte, politique: PolitiqueTamis): Result<true, MotifIgnore> {
  if (evenement.type !== EVENEMENT_DECLENCHEUR) return tamis.fail("type_evenement");
  if (evenement.boardId !== politique.boardId || evenement.listId !== politique.listeId) {
    return tamis.fail("hors_delegation");
  }
  if (!sourceTriable(evenement.source, politique)) return tamis.fail("source_exclue");
  return tamis.ok(true);
}
