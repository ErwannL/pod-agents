/**
 * Aides communes aux tests de Tamis : un faux modèle qui trie par noms, et la
 * création d'une carte entrante avec son événement (`RunEvent` du socle).
 */
import type { RunEvent } from "@pod/gateway";
import type { Environnement } from "./simulation/environnement.ts";
import { appel, modeleScripte, outilFinalOffert, type FauxModele } from "./simulation/modeles-factices.ts";
import { A, LISTES } from "./simulation/monde-demo.ts";
import type { ActeurSim, CarteSim } from "./simulation/orqea-simule.ts";

export interface ChoixParNoms {
  readonly etiquettes?: readonly string[];
  readonly priorite?: string | null;
  readonly liste?: string | null;
  readonly doublons?: readonly number[];
  readonly manquants?: readonly string[];
  readonly confiance?: "haute" | "faible";
  readonly raison?: string;
}

/** Faux modèle qui trie avec les noms donnés, résolus dans ce qu'il voit (comme un vrai modèle). */
export function trieur(choix: ChoixParNoms = {}): FauxModele {
  return modeleScripte("faux-trieur", (vu, requete) => {
    const id = <T extends { id: number; titre: string }>(liste: readonly T[], titre: string) => {
      const trouve = liste.find((x) => x.titre === titre);
      if (!trouve) throw new Error(`« ${titre} » absent de ce que voit le modèle`);
      return trouve.id;
    };
    return [
      appel(outilFinalOffert(requete), {
        taskId: vu.carte.id,
        labelIds: (choix.etiquettes ?? ["Bug", "Paiement"]).map((t) => id(vu.etiquettes, t)),
        priorityId: choix.priorite === null ? null : id(vu.priorites, choix.priorite ?? "Urgente"),
        listId: choix.liste === null ? null : id(vu.listes_cibles, choix.liste ?? "Bugs"),
        duplicateIds: [...(choix.doublons ?? [])],
        missing: [...(choix.manquants ?? [])],
        confidence: choix.confiance ?? "haute",
        reason: choix.raison ?? "Paiement en échec sur mobile.",
      }),
    ];
  });
}

/** Une carte arrive dans « À trier » (formulaire par défaut) et Orqea émet `card.created`. */
export function nouvelleCarte(
  env: Environnement,
  c: { titre?: string; description?: string; source?: string; listId?: number; acteur?: ActeurSim } = {},
): { carte: CarteSim; evenement: RunEvent } {
  const source = c.source ?? "form";
  return env.orqea.creerCarte({
    listId: c.listId ?? LISTES.aTrier,
    titre: c.titre ?? "Le paiement échoue sur Android",
    description: c.description ?? "Le paiement par carte est refusé depuis ce matin sur l'application Android.",
    source,
    acteur: c.acteur ?? (source === "manual" ? { type: "user", userId: A.id } : { type: "system" }),
  });
}

/** Appels d'écriture reçus par Orqea (tout ce qui n'est pas une lecture). */
export function ecritures(env: Pick<Environnement, "orqea">) {
  return env.orqea.appels.filter((a) => a.method !== "GET");
}
