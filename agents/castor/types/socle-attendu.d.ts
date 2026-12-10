/**
 * Déclaration PROVISOIRE de l'API du socle telle que la documente le cahier commun
 * (docs/cahier-des-charges.md, « Socle commun »). Types seulement, aucune implémentation :
 * elle permet de typer `agent.ts` tant que `packages/core` n'existe pas.
 * À SUPPRIMER dès que `@pod-agents/core` est disponible dans le monorepo.
 */
declare module "@pod-agents/core" {
  export type AgentTrigger = "chat" | "schedule" | "event";

  export interface AgentConfig {
    id: string;
    name: string;
    /** "auto" : résolu par Orqea (clé de l'utilisateur, sinon Orqea Auto). */
    model: string;
    systemPrompt: string;
    tools: readonly string[];
    maxIterations: number;
    triggers: readonly AgentTrigger[];
  }

  export function defineAgent<T extends AgentConfig>(config: T): T;
}
