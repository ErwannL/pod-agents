/**
 * Stockage de Tamis en mémoire : tests et développement seulement. Une seule
 * instance, rien de persistant. La production attend l'implémentation du socle
 * (base du Pod et Redis), voir `stockage.ts`.
 */
import type { tamis } from "@pod/tools";
import type { ElementFile, EtatDelegation, Reservation, StockageTamis } from "./stockage.ts";

type Suggestion = tamis.Suggestion;
type EntreeJournal = tamis.EntreeJournal;

export function creerStockageMemoire(horloge: () => Date = () => new Date()): StockageTamis {
  const suggestions = new Map<string, Suggestion>();
  const journal = new Map<string, EntreeJournal>();
  const verrous = new Map<string, number>();
  const terminees = new Set<string>();
  const cartesTriees = new Set<number>();
  const revisionsProduites = new Set<string>();
  const compteurs = new Map<string, number>();
  const file = new Map<string, ElementFile>();
  const etats = new Map<string, EtatDelegation>();

  return {
    suggestions: {
      async enregistrer(s) {
        suggestions.set(s.id, s);
      },
      async obtenir(id) {
        return suggestions.get(id);
      },
      async parCarte(cardId) {
        return [...suggestions.values()].filter((s) => s.cardId === cardId);
      },
      async parListe(listeId) {
        return [...suggestions.values()].filter((s) => s.listeId === listeId);
      },
      async decider(id, statut, par, le) {
        const s = suggestions.get(id);
        if (!s) return undefined;
        const decidee: Suggestion = { ...s, statut, decideePar: par, decideeLe: le.toISOString() };
        suggestions.set(id, decidee);
        return decidee;
      },
    },
    journal: {
      async enregistrer(e) {
        journal.set(e.id, e);
      },
      async obtenir(id) {
        return journal.get(id);
      },
      async parListe(listeId) {
        return [...journal.values()].filter((e) => e.listeId === listeId);
      },
      async parCarte(cardId) {
        return [...journal.values()].filter((e) => e.cardId === cardId);
      },
      async marquerAnnulee(id, par, le) {
        const e = journal.get(id);
        if (!e) return undefined;
        const annulee: EntreeJournal = { ...e, annuleeLe: le.toISOString(), annuleePar: par };
        journal.set(id, annulee);
        return annulee;
      },
    },
    idempotence: {
      async reserver(cle, ttlMs): Promise<Reservation> {
        if (terminees.has(cle)) return "deja_traitee";
        const expire = verrous.get(cle);
        if (expire !== undefined && expire > horloge().getTime()) return "en_cours";
        verrous.set(cle, horloge().getTime() + ttlMs);
        return "reservee";
      },
      async terminer(cle, cardId) {
        terminees.add(cle);
        cartesTriees.add(cardId);
        verrous.delete(cle);
      },
      async liberer(cle) {
        verrous.delete(cle);
      },
      async carteTriee(cardId) {
        return cartesTriees.has(cardId);
      },
      async noterRevisionProduite(cardId, revision) {
        revisionsProduites.add(`${cardId}:${revision}`);
      },
      async estRevisionProduite(cardId, revision) {
        return revisionsProduites.has(`${cardId}:${revision}`);
      },
    },
    compteurs: {
      async incrementerSiSous(cle, plafond) {
        const valeur = compteurs.get(cle) ?? 0;
        if (valeur >= plafond) return { accepte: false, valeur };
        compteurs.set(cle, valeur + 1);
        return { accepte: true, valeur: valeur + 1 };
      },
      async lire(cle) {
        return compteurs.get(cle) ?? 0;
      },
    },
    file: {
      async ajouter(element) {
        const existant = file.get(element.cle);
        file.set(element.cle, existant ? { ...element, ajouteLe: existant.ajouteLe } : element);
      },
      async lister(delegationId, limite) {
        return [...file.values()]
          .filter((e) => e.delegationId === delegationId)
          .sort((a, b) => a.ajouteLe.localeCompare(b.ajouteLe))
          .slice(0, limite);
      },
      async contient(cle) {
        return file.has(cle);
      },
      async retirer(cle) {
        file.delete(cle);
      },
      async taille(delegationId) {
        return [...file.values()].filter((e) => e.delegationId === delegationId).length;
      },
    },
    delegations: {
      async obtenir(id) {
        return etats.get(id);
      },
      async parListe(listeId) {
        return [...etats.values()].filter((e) => e.listeId === listeId);
      },
      async enregistrer(etat) {
        etats.set(etat.delegationId, etat);
      },
    },
    async purger(avant) {
      const limite = avant.toISOString();
      let n = 0;
      for (const [id, s] of suggestions) {
        if (s.creeeLe >= limite) continue;
        suggestions.delete(id);
        n += 1;
      }
      for (const [id, e] of journal) {
        if (e.creeLe >= limite) continue;
        journal.delete(id);
        n += 1;
      }
      return n;
    },
    async effacerUtilisateur(userId) {
      for (const [id, s] of suggestions) if (s.proprietaireId === userId || s.decideePar === userId) suggestions.delete(id);
      for (const [id, e] of journal) if (e.proprietaireId === userId || e.annuleePar === userId) journal.delete(id);
      for (const [id, etat] of etats) {
        if (etat.proprietaireId !== userId) continue;
        etats.delete(id);
        for (const [cle, element] of file) if (element.delegationId === id) file.delete(cle);
      }
    },
  };
}
