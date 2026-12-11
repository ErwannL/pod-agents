/**
 * Castor — l'agent développeur du Pod (cahier : docs/agents/castor.md).
 *
 * À partir d'une carte, il modifie le dépôt lié au board dans la copie de travail d'un run tenue par
 * Orqea, puis propose la pull request. V2 (plan d'abord) et V3 (réparation de CI, déclencheur `event`
 * sous délégation) sont derrière `CASTOR_PLAN_FIRST` et `CASTOR_CI_REPAIR`. Outils : `@pod/tools`
 * (`castor.*`, plus `get_task` du socle).
 */

import { defineAgent, type AgentDefinition } from "@pod/core";
import { castor } from "@pod/tools";

/** Arbre du dépôt (500 entrées) et fichiers lus par plages de 800 lignes : au-delà des limites par défaut. */
export const CASTOR_RESULT_LIMITS = { maxItems: 500, maxStringLength: 100_000, maxResultBytes: 128_000 } as const;

/** Déclaration de Castor pour une configuration (par défaut : l'environnement, voir `castor.loadCastorConfig`). */
export function defineCastor(config: castor.CastorConfig = castor.loadCastorConfig()): AgentDefinition {
  return defineAgent({
    id: "castor",
    name: "Castor",
    description: "Agent développeur : à partir d'une carte, modifie le dépôt lié au board et propose la pull request.",
    // Résolu comme dans Orqea (clé de l'utilisateur, sinon Orqea Auto) ; recommandé : le meilleur modèle de code.
    model: "auto",
    recommendedModel: "claude-opus-5-5",
    effort: "high",
    systemPrompt: "./prompt.md",
    tools: castor.castorToolNames(config),
    maxIterations: config.maxIterations,
    // V1/V2 : conversation. V3 : aussi l'événement « run de CI en échec », sous une délégation SEC-14
    // limitée au dépôt (`Delegation.repo`) et aux branches agent/* (`Delegation.branchPattern`).
    triggers: config.ciRepair ? ["chat", "event"] : ["chat"],
    version: "1.0.0",
    limits: {
      maxDurationMs: config.runTimeoutMs,
      maxTotalTokens: config.maxTotalTokens,
      // Un appel d'outil peut lire un fichier ou appliquer un patch côté Orqea (copie de travail Git).
      toolTimeoutMs: 30_000,
      // Un patch ou une description de PR tient dans un tour.
      maxOutputTokensPerCall: 32_000,
    },
    limitsRationale:
      "Cahier de Castor (docs/agents/castor.md, « Règles de permissions » : Temps, et « Modèles, coûts et quotas » : itérations et temps de l'agent actuel) : explorer un dépôt, lire avant d'écrire, un patch par fichier, puis finish_run et la proposition demandent jusqu'à 40 tours et 10 min par exécution, sous la durée de vie de 15 min du jeton pod.",
    // Au-delà des 50 éléments et 4 000 caractères par défaut ; le JSON rendu au modèle reste borné à 128 Ko.
    resultLimits: CASTOR_RESULT_LIMITS,
  });
}

export default defineCastor();
