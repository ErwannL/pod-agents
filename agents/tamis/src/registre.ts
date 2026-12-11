/**
 * Registre d'outils de Tamis : le registre par défaut du socle (`createDefaultRegistry`,
 * qui contient déjà `propose_triage`, `propose_merge` et `propose_move_board`), plus
 * `apply_triage`, niveau `delegated`.
 *
 * ATTENDU DU SOCLE : que la suite de cloisonnement (`evals/isolation`) sache sonder un
 * outil `delegated` (en contexte différé, sous délégation). Elle appelle aujourd'hui
 * chaque outil du registre par défaut en `chat`, où le registre refuse toujours un outil
 * `delegated` (`denied`) : l'y enregistrer ferait échouer l'entrée nominale et le jeton
 * révoqué. `apply_triage` est donc enregistré ici, et sondé en contexte délégué par
 * `test/outils/cloisonnement-delegue.test.ts`.
 */
import { createDefaultRegistry, tamis, type ToolRegistry } from "@pod/tools";

export function creerRegistreTamis(): ToolRegistry {
  return createDefaultRegistry().register(tamis.OUTIL_DELEGUE_TAMIS);
}
