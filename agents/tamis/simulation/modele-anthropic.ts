/**
 * Adaptateur `ModelClient` vers l'API Claude, pour les evals de Tamis
 * (`evals/tamis/executer.ts`). En production, c'est le socle qui résout le
 * modèle (`model: "auto"`) et fournit le `ModelClient` : ce fichier n'est pas
 * branché dans l'agent.
 *
 * Choix (voir `DECISIONS.md`) :
 * - API beta des messages, pour les replis côté serveur (`fallbacks: "default"`) :
 *   si le modèle décline une requête, l'API la rejoue sur un modèle de repli dans
 *   le même appel. Désactivable (`replis: false`).
 * - Effort explicite (`output_config.effort`, « medium » par défaut) ; la réflexion
 *   reste celle par défaut du modèle (paramètre `thinking` omis).
 * - `tool_choice` laissé à « auto » : le choix forcé est refusé par les modèles
 *   récents, et la boucle de Tamis relance déjà un modèle qui répond sans outil.
 * - Pas de `strict` : les schémas d'outils utilisent des mots-clés que le mode
 *   strict ne garantit pas ; les handlers revalident tout, de toute façon.
 * - Les blocs bruts de la réponse (réflexion, repli) sont renvoyés tels quels au
 *   tour suivant : l'historique n'est jamais réécrit.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ModelClient, ModelContentBlock, ModelRequest, ModelResponse } from "../src/socle.js";

type BlocReponse = Anthropic.Beta.Messages.BetaContentBlock;
type BlocRequete = Anthropic.Beta.Messages.BetaContentBlockParam;
type MessageRequete = Anthropic.Beta.Messages.BetaMessageParam;
type ParametresCreation = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export const MODELE_EVAL_PAR_DEFAUT = "claude-opus-5-5";
export const BETA_REPLIS = "server-side-fallback-2026-07-01";

/** Le strict nécessaire du client du SDK : remplaçable par un faux dans les tests. */
export interface ClientMessages {
  readonly beta: {
    readonly messages: {
      create(
        params: ParametresCreation,
        options?: { signal?: AbortSignal },
      ): PromiseLike<Anthropic.Beta.Messages.BetaMessage>;
    };
  };
}

export interface OptionsModeleAnthropic {
  readonly modele?: string;
  readonly effort?: Effort;
  /** Replis côté serveur en cas de refus (activés par défaut). */
  readonly replis?: boolean;
  /** Client injecté (tests) ; sinon `new Anthropic()`, qui lit ses identifiants dans l'environnement. */
  readonly client?: ClientMessages;
}

export interface ModeleAnthropic extends ModelClient {
  /** Dernière erreur de l'API, pour qu'une eval s'arrête net sur une clé invalide. */
  readonly erreurs: unknown[];
}

/**
 * Après un repli en cours de réponse, les blocs de réflexion et d'appel d'outil
 * placés avant le dernier bloc `fallback` ne sont ni exécutés ni renvoyés ; le
 * bloc `fallback` reste à sa place.
 */
function blocsRetenus(contenu: readonly BlocReponse[]): BlocReponse[] {
  const bascule = contenu.findLastIndex((b) => b.type === "fallback");
  if (bascule < 0) return [...contenu];
  return contenu.filter(
    (b, i) => i >= bascule || !(b.type === "thinking" || b.type === "redacted_thinking" || b.type === "tool_use"),
  );
}

function versBlocs(contenu: readonly BlocReponse[]): ModelContentBlock[] {
  const blocs: ModelContentBlock[] = [];
  for (const b of contenu) {
    if (b.type === "text") blocs.push({ type: "text", text: b.text });
    else if (b.type === "tool_use") blocs.push({ type: "tool_call", id: b.id, name: b.name, input: b.input });
    // Réflexion, repli et autres blocs internes : gardés bruts pour le tour suivant.
  }
  return blocs;
}

function versArret(raison: Anthropic.Beta.Messages.BetaStopReason | null): ModelResponse["stop"] {
  switch (raison) {
    case "tool_use":
      return "tool_call";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "end";
  }
}

export function creerModeleAnthropic(options: OptionsModeleAnthropic = {}): ModeleAnthropic {
  const modele = options.modele ?? MODELE_EVAL_PAR_DEFAUT;
  const effort: Effort = options.effort ?? "medium";
  const replis = options.replis ?? true;
  const client: ClientMessages = options.client ?? new Anthropic();
  // Contenu brut de chaque réponse, retrouvé par le tableau rendu à la boucle de Tamis.
  const bruts = new WeakMap<readonly ModelContentBlock[], BlocRequete[]>();
  const erreurs: unknown[] = [];

  const versMessage = (m: ModelRequest["messages"][number]): MessageRequete => {
    const brut = m.role === "assistant" ? bruts.get(m.content) : undefined;
    if (brut) return { role: "assistant", content: brut };
    const content: BlocRequete[] = m.content.map((b): BlocRequete => {
      if (b.type === "text") return { type: "text", text: b.text };
      if (b.type === "tool_call") {
        return { type: "tool_use", id: b.id, name: b.name, input: b.input as Record<string, unknown> };
      }
      return { type: "tool_result", tool_use_id: b.callId, content: b.content, ...(b.isError ? { is_error: true } : {}) };
    });
    return { role: m.role, content };
  };

  return {
    id: modele,
    erreurs,
    async complete(requete, signal) {
      const params: ParametresCreation = {
        model: modele,
        max_tokens: requete.maxTokens,
        system: requete.system,
        messages: requete.messages.map(versMessage),
        tools: requete.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
        })),
        output_config: { effort },
        ...(replis ? { betas: [BETA_REPLIS], fallbacks: "default" as const } : {}),
      };
      let reponse: Anthropic.Beta.Messages.BetaMessage;
      try {
        reponse = await client.beta.messages.create(params, signal ? { signal } : {});
      } catch (erreur) {
        erreurs.push(erreur);
        throw erreur;
      }
      const retenus = blocsRetenus(reponse.content);
      const contenu = versBlocs(retenus);
      bruts.set(contenu, retenus as unknown as BlocRequete[]);
      const u = reponse.usage;
      return {
        content: contenu,
        stop: versArret(reponse.stop_reason),
        usage: {
          inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
          outputTokens: u.output_tokens,
        },
      };
    },
  };
}

/** Erreur qui rend l'eval inutile (identifiants, droits, modèle inconnu, requête mal formée). */
export function estErreurFatale(erreur: unknown): boolean {
  return (
    erreur instanceof Anthropic.AuthenticationError ||
    erreur instanceof Anthropic.PermissionDeniedError ||
    erreur instanceof Anthropic.NotFoundError ||
    erreur instanceof Anthropic.BadRequestError
  );
}

export function decrireErreur(erreur: unknown): string {
  // Le message d'une erreur de l'API commence déjà par son statut HTTP.
  return erreur instanceof Error ? erreur.message : String(erreur);
}
