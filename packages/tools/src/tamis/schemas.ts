/**
 * Schémas des outils d'écriture de Tamis, construits à chaque exécution avec des
 * `enum` des ids du board de la carte : le modèle ne peut désigner qu'un élément
 * existant. Les titres (donnée non fiable) ne figurent jamais dans les schémas :
 * ils sont remis dans le message encadré, les schémas ne portent que des ids.
 */
import type { JsonSchema } from "../../../../agents/tamis/src/socle.js";
import { RAISON_MAX } from "./texte.js";
import type { CadreTri } from "./vocabulaire.js";
import { CODES_MANQUANTS, ETIQUETTES_MAX, NIVEAUX_CONFIANCE } from "./vocabulaire.js";

function tableauFerme(ids: readonly number[], max: number, description: string): JsonSchema {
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

function choixOuNull(ids: readonly number[], description: string): JsonSchema {
  return { type: ["integer", "null"], enum: [...ids, null], description };
}

const RAISON: JsonSchema = {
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

/** Schéma commun de `propose_triage` et `apply_triage`. */
export function schemaTri(cadre: CadreTri): JsonSchema {
  const { vocabulaire } = cadre;
  return {
    type: "object",
    additionalProperties: false,
    required: ["labelIds", "priorityId", "listId", "duplicateIds", "missing", "confidence", "reason"],
    properties: {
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

/** Schéma de `propose_merge` : la carte entrante et ses candidats, rien d'autre. */
export function schemaFusion(carteId: number, candidats: readonly number[]): JsonSchema {
  const ids = [carteId, ...candidats];
  return {
    type: "object",
    additionalProperties: false,
    required: ["primaryId", "duplicateIds", "reason"],
    properties: {
      primaryId: { type: "integer", enum: ids, description: "Carte principale qui reste." },
      duplicateIds: tableauFerme(ids, ids.length - 1, "Cartes à relier à la principale par un commentaire."),
      reason: RAISON,
    },
  };
}

/** Schéma de `propose_move_board` : uniquement les boards de routage autorisés. */
export function schemaChangementBoard(boardsCibles: readonly number[]): JsonSchema {
  return {
    type: "object",
    additionalProperties: false,
    required: ["boardId", "reason"],
    properties: {
      boardId: { type: "integer", enum: [...boardsCibles], description: "Board de destination." },
      reason: RAISON,
    },
  };
}
