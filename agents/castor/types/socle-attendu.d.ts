/**
 * Déclaration PROVISOIRE de l'API du socle telle que la documente le cahier commun
 * (docs/cahier-des-charges.md, « Socle commun »), plus ce que la V3 de Castor attend du socle.
 * Types seulement, aucune implémentation : elle permet de typer `agent.ts` tant que
 * `packages/core` n'existe pas dans cette branche.
 * À SUPPRIMER dès que le socle est disponible dans le monorepo (voir agents/castor/README.md pour
 * les écarts constatés avec la branche du socle).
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

  // -------------------------------------------------------------------------------------------
  // Attendu pour la V3 (réparation de CI déléguée). Rien de ceci n'est appelé par Castor
  // aujourd'hui : Castor fournit les fonctions pures (`ciFixDelegationVerdict`,
  // `parseCastorEvent`, `castorEventMessage`) que ces briques du socle devront appeler.
  //
  // État constaté sur `feat/core-socle` @ 0e3543b (non fusionné, non rebasé ici) :
  // - l'écriture sans clic y passe par un outil de niveau `delegated` dont le handler reçoit
  //   `tc.writer.post(route, params, body)`, limité aux routes `delegatedWrite: true` : c'est la
  //   brique qui remplacera `DelegatedProposalExecutor` ci-dessous (un outil délégué de Castor
  //   poserait F3 avec le corps de `propose_ci_fix`, après `ciFixDelegationVerdict`) ;
  // - `writesWithoutConfirmation` y liste des NOMS D'OUTILS délégués, pas `castor.push_ci_fix` ;
  // - `Delegation` n'a pas de `scope` (dépôts, branches) : il manque pour la V3 ;
  // - l'événement (`runEventSchema`, strict) a `cardId` mais pas de `ciRunId` : il manque pour la V3.

  /**
   * Délégation SEC-14, frappée et révoquée par Orqea. Celle du socle (`id`, `agentId`, `boardIds`,
   * `tools`, `writesWithoutConfirmation`) PLUS un périmètre de dépôt et de branches : sans `scope`,
   * Castor refuse toute écriture sans confirmation.
   */
  export interface Delegation {
    readonly id: string;
    readonly agentId: string;
    readonly boardIds: readonly string[];
    readonly tools: readonly string[];
    /** Pour Castor, au plus `["castor.push_ci_fix"]`. */
    readonly writesWithoutConfirmation: readonly string[];
    readonly scope: {
      /** Dépôts liés aux boards délégués, par nom complet (`acme/shop`). */
      readonly repositories: readonly string[];
      /** Pour Castor, exactement `["agent/*"]`. */
      readonly branches: readonly string[];
    } | null;
  }

  /**
   * Exécution différée (déclencheur `event`) : Orqea appelle `POST /agents/castor/runs` avec
   * `{ trigger: "event", delegationId, idempotencyKey: "ci:<ciRunId>", event }`, où `event` vaut
   * `{ type: "ci_run.failed", taskId, ciRunId }`. Le socle construit le contexte avec la délégation
   * et le jeton associé, puis lance Castor avec `castorEventMessage(parseCastorEvent(event))` comme
   * premier message. Un événement que `parseCastorEvent` refuse n'exécute rien.
   */
  export interface DeferredAgentRun {
    readonly agentId: string;
    readonly trigger: "event";
    readonly delegation: Delegation;
    readonly event: Readonly<Record<string, unknown>>;
    readonly correlationId: string;
  }

  /**
   * Exécution d'une proposition sans confirmation, sous délégation. Le socle l'appelle à la place
   * de l'émission vers le front seulement si `ciFixDelegationVerdict(delegation, proposal)` répond
   * `allowed` ; sinon la proposition reste à confirmer par l'utilisateur. L'appel part avec le jeton
   * de la délégation et Orqea revérifie la délégation (route F3 du contrat de Castor).
   */
  export interface DelegatedProposalExecutor {
    execute(
      delegation: Delegation,
      call: { readonly method: "POST"; readonly path: string; readonly body: Readonly<Record<string, unknown>> },
    ): Promise<{ status: number; body: unknown }>;
  }
}
