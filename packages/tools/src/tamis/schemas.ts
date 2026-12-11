/**
 * Schémas des outils de Tamis, à deux niveaux :
 *
 * 1. Entrées enregistrées dans le registre du socle (`z.strictObject`) : clés fermées
 *    (une clé inconnue comme `userId` fait refuser l'appel entier), valeurs laissées
 *    au handler. C'est voulu : le handler revalide chaque valeur contre le vocabulaire
 *    relu côté serveur (`analyserChoixTri`), garde les valeurs valides et compte les
 *    autres en refus, au lieu de rejeter tout le tri pour un seul id hors liste.
 * 2. Schémas montrés au modèle, construits à chaque exécution avec des `enum` des ids
 *    du board de la carte : le modèle ne peut désigner qu'un élément existant. Ils
 *    passent par `AgentToolset.specs` (le socle accepte un jeu d'outils propre à une
 *    exécution). Les titres (donnée non fiable) n'y figurent jamais : ils sont dans le
 *    message encadré, les schémas ne portent que des ids.
 */
import { z } from "zod";
import { RAISON_MAX } from "./texte.ts";
import type { CadreTri } from "./vocabulaire.ts";
import { CODES_MANQUANTS, ETIQUETTES_MAX, NIVEAUX_CONFIANCE } from "./vocabulaire.ts";

export type SchemaJson = Record<string, unknown>;

const carteTriee = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("Identifiant de la carte triée (celle du bloc de données).");
const libre = (description: string) => z.unknown().optional().describe(description);

/** Entrée de `propose_triage` et `apply_triage` dans le registre. */
export const ENTREE_TRI = z.strictObject({
  taskId: carteTriee,
  labelIds: libre("Étiquettes du board à ajouter (ids de la liste fournie)."),
  priorityId: libre("Priorité du board, ou null pour ne pas en proposer."),
  listId: libre("Liste du même board où ranger la carte, ou null pour la laisser."),
  duplicateIds: libre("Cartes candidates qui décrivent exactement le même problème."),
  missing: libre("Informations manquantes à un signalement de bug."),
  confidence: libre("« haute » ou « faible » ; « faible » si tu hésites."),
  reason: libre("Une seule phrase en français, texte brut, sans lien ni mise en forme."),
});

/** Entrée de `propose_merge` dans le registre. */
export const ENTREE_FUSION = z.strictObject({
  taskId: carteTriee,
  primaryId: libre("Carte principale qui reste."),
  duplicateIds: libre("Cartes à relier à la principale par un commentaire."),
  reason: libre("Une seule phrase en français, texte brut."),
});

/** Entrée de `propose_move_board` dans le registre. */
export const ENTREE_CHANGEMENT_BOARD = z.strictObject({
  taskId: carteTriee,
  boardId: libre("Board de destination."),
  reason: libre("Une seule phrase en français, texte brut."),
});

function tableauFerme(ids: readonly number[], max: number, description: string): SchemaJson {
  if (ids.length === 0) {
    return { type: "array", items: { type: "integer" }, maxItems: 0, description: `${description} (aucun choix possible : liste vide)` };
  }
  return {
    type: "array",
    items: { type: "integer", enum: [...ids] },
    uniqueItems: true,
    maxItems: Math.min(max, ids.length),
    description,
  };
}

function choixOuNull(ids: readonly number[], description: string): SchemaJson {
  return { type: ["integer", "null"], enum: [...ids, null], description };
}

function carteDuRun(cardId: number): SchemaJson {
  return { type: "integer", enum: [cardId], description: "Identifiant de la carte triée (celle du bloc de données)." };
}

const RAISON: SchemaJson = {
  type: "string",
  maxLength: RAISON_MAX,
  description: "Une seule phrase en français, texte brut, sans lien ni mise en forme.",
};

/** Ids des listes vers lesquelles un déplacement a un effet. */
export function listesCibles(cadre: CadreTri): number[] {
  return cadre.vocabulaire.listes
    .filter((l) => l.id !== cadre.listeSurveilleeId && l.id !== cadre.carte.listId)
    .map((l) => l.id);
}

/** Schéma montré au modèle pour `propose_triage` et `apply_triage`. */
export function schemaTri(cadre: CadreTri): SchemaJson {
  const { vocabulaire } = cadre;
  return {
    type: "object",
    additionalProperties: false,
    required: ["taskId", "labelIds", "priorityId", "listId", "duplicateIds", "missing", "confidence", "reason"],
    properties: {
      taskId: carteDuRun(cadre.carte.id),
      labelIds: tableauFerme(
        vocabulaire.etiquettes.map((e) => e.id),
        ETIQUETTES_MAX,
        "Étiquettes du board à ajouter (ids de la liste fournie).",
      ),
      priorityId: choixOuNull(
        vocabulaire.priorites.map((p) => p.id),
        "Priorité du board, ou null pour ne pas en proposer.",
      ),
      listId: choixOuNull(listesCibles(cadre), "Liste du même board où ranger la carte, ou null pour la laisser."),
      duplicateIds: tableauFerme(
        cadre.candidatsDoublons,
        cadre.candidatsDoublons.length,
        "Cartes candidates qui décrivent exactement le même problème.",
      ),
      missing: {
        type: "array",
        items: { type: "string", enum: [...CODES_MANQUANTS] },
        uniqueItems: true,
        description: "Informations manquantes à un signalement de bug.",
      },
      confidence: {
        type: "string",
        enum: [...NIVEAUX_CONFIANCE],
        description: "« faible » si tu hésites : rien ne sera rangé sans clic.",
      },
      reason: RAISON,
    },
  };
}

/** Schéma montré au modèle pour `propose_merge` : la carte entrante et ses candidats, rien d'autre. */
export function schemaFusion(carteId: number, candidats: readonly number[]): SchemaJson {
  const ids = [carteId, ...candidats];
  return {
    type: "object",
    additionalProperties: false,
    required: ["taskId", "primaryId", "duplicateIds", "reason"],
    properties: {
      taskId: carteDuRun(carteId),
      primaryId: { type: "integer", enum: ids, description: "Carte principale qui reste." },
      duplicateIds: tableauFerme(ids, ids.length - 1, "Cartes à relier à la principale par un commentaire."),
      reason: RAISON,
    },
  };
}

/** Schéma montré au modèle pour `propose_move_board` : uniquement les boards de routage autorisés. */
export function schemaChangementBoard(carteId: number, boardsCibles: readonly number[]): SchemaJson {
  return {
    type: "object",
    additionalProperties: false,
    required: ["taskId", "boardId", "reason"],
    properties: {
      taskId: carteDuRun(carteId),
      boardId: { type: "integer", enum: [...boardsCibles], description: "Board de destination." },
      reason: RAISON,
    },
  };
}
