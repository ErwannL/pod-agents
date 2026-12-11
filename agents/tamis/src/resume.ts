/**
 * Résumé quotidien du tri, construit depuis le journal :
 * « 12 entrées triées, 2 doublons fusionnés, 1 à votre attention ».
 */
import type { tamis } from "@pod/tools";
import { jourLocal } from "./config.ts";

type Suggestion = tamis.Suggestion;
type EntreeJournal = tamis.EntreeJournal;

export interface ResumeTri {
  readonly jour: string;
  /** Cartes rangées ou suggérées (issue `applique` ou `suggere`). */
  readonly triees: number;
  readonly appliquees: number;
  readonly suggerees: number;
  /** Fusions acceptées ce jour-là. */
  readonly doublonsFusionnes: number;
  /** Cartes pour lesquelles au moins un doublon a été repéré. */
  readonly doublonsReperes: number;
  /** Tris en échec ou en conflit : un humain doit regarder. */
  readonly aVotreAttention: number;
  readonly annulees: number;
  readonly texte: string;
}

function pluriel(n: number, singulier: string, plurielForme: string): string {
  return `${n} ${n > 1 ? plurielForme : singulier}`;
}

export function texteResume(r: Pick<ResumeTri, "triees" | "doublonsFusionnes" | "aVotreAttention">): string {
  const parties = [pluriel(r.triees, "entrée triée", "entrées triées")];
  parties.push(
    r.doublonsFusionnes === 0 ? "aucun doublon fusionné" : pluriel(r.doublonsFusionnes, "doublon fusionné", "doublons fusionnés"),
  );
  parties.push(r.aVotreAttention === 0 ? "rien à votre attention" : `${r.aVotreAttention} à votre attention`);
  return parties.join(", ");
}

/**
 * Le « doublon fusionné » compte les cartes rattachées par une fusion acceptée :
 * une fusion de trois cartes sous une principale compte deux doublons.
 */
export function construireResume(
  entrees: readonly EntreeJournal[],
  suggestions: readonly Suggestion[],
  jour: string,
  fuseau: string,
): ResumeTri {
  const duJour = entrees.filter((e) => jourLocal(new Date(e.creeLe), fuseau) === jour);
  const appliquees = duJour.filter((e) => e.issue === "applique").length;
  const suggerees = duJour.filter((e) => e.issue === "suggere").length;
  const aVotreAttention = duJour.filter((e) => e.issue === "a_votre_attention").length;
  const doublonsReperes = duJour.filter((e) => e.doublons > 0).length;
  const annulees = entrees.filter(
    (e) => e.annuleeLe !== undefined && jourLocal(new Date(e.annuleeLe), fuseau) === jour,
  ).length;
  const doublonsFusionnes = suggestions
    .filter(
      (s) =>
        s.type === "fusion" &&
        s.statut === "acceptee" &&
        s.decideeLe !== undefined &&
        jourLocal(new Date(s.decideeLe), fuseau) === jour,
    )
    .reduce((total, s) => total + (s.fusion?.relieesIds.length ?? 0), 0);
  const triees = appliquees + suggerees;
  return {
    jour,
    triees,
    appliquees,
    suggerees,
    doublonsFusionnes,
    doublonsReperes,
    aVotreAttention,
    annulees,
    texte: texteResume({ triees, doublonsFusionnes, aVotreAttention }),
  };
}

/** Taux d'accord de la période d'essai : suggestions acceptées sur suggestions décidées. */
export function tauxAccord(suggestions: readonly Suggestion[]): {
  readonly decidees: number;
  readonly acceptees: number;
  readonly taux: number | null;
} {
  const essai = suggestions.filter((s) => s.dryRun && s.type === "tri" && s.statut !== "en_attente");
  const acceptees = essai.filter((s) => s.statut === "acceptee").length;
  return { decidees: essai.length, acceptees, taux: essai.length === 0 ? null : acceptees / essai.length };
}
