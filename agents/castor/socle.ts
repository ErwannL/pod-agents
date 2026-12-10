/**
 * Seul point d'import du socle pour Castor (`@pod-agents/core`, `@pod-agents/tools`,
 * `@pod-agents/proposals`). Les noms viennent du cahier commun ; s'ils changent dans le socle,
 * seul ce fichier change.
 *
 * Reste à brancher quand le socle existera (voir docs/agents/castor.md, « Intégration au socle ») :
 * - enregistrer les outils neutres de `createCastorExecution` dans le registre du socle
 *   (nom, description, schéma, niveau, handler) ;
 * - fournir à chaque exécution le transport Orqea lié au jeton `pod` et le journal ;
 * - appeler `finalize()` quand `runAgent` s'arrête (fin, plafond d'itérations, plafond de temps) ;
 * - convertir `CastorProposal` au format de `packages/proposals`.
 */
export { defineAgent } from "@pod-agents/core";
