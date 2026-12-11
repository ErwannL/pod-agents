// Résolution du modèle d'un agent (`model: "auto"`), comme `resolveAiSource` dans Orqea :
// clé de l'utilisateur, sinon Orqea Auto.
//
// ─── QUESTION OUVERTE ─────────────────────────────────────────────────────────────────────────
// Comment le Pod apprend-il la source de modèle de l'utilisateur auprès d'Orqea ? Le cahier ne le
// dit pas. Le Pod l'isole derrière l'interface `AiSourceProvider` :
//   - DÉFAUT (`POD_AI_SOURCE=env`, `EnvAiSourceProvider`) : la configuration du serveur décide pour
//     tous les utilisateurs — clé Anthropic d'Orqea (`ANTHROPIC_API_KEY`) si elle est présente,
//     sinon Orqea Auto (`ORQEA_AUTO_URL`). Aucune clé d'utilisateur ne transite.
//   - `POD_AI_SOURCE=orqea` (`OrqeaAiSourceProvider`) : `GET /api/pod/ai-source` avec le jeton pod
//     (route à créer dans Orqea), qui rend `{ source: "user_key", provider: "anthropic", apiKey }`,
//     `{ source: "orqea_key" }` ou `{ source: "orqea_auto" }`. La clé reçue ne sert qu'à l'appel en
//     cours : jamais stockée, jamais journalisée (SEC-11, SEC-12).
// ───────────────────────────────────────────────────────────────────────────────────────────────

import type { UserContext } from "../context.ts";
import { ConfigError } from "../errors.ts";
import type { OrqeaClient } from "../orqea/client.ts";
import type { Effort, ModelProvider } from "./types.ts";

export type AiSource =
  | { kind: "anthropic"; via: "user_key" | "orqea_key"; apiKey?: string }
  | { kind: "orqea-auto"; via: "orqea_auto" };

export interface AiSourceProvider {
  resolve(ctx: UserContext): Promise<AiSource>;
}

/** Défaut : la configuration du serveur décide (voir la question ouverte ci-dessus). */
export class EnvAiSourceProvider implements AiSourceProvider {
  private readonly hasAnthropicKey: boolean;
  private readonly hasOrqeaAuto: boolean;

  constructor(options: { hasAnthropicKey: boolean; hasOrqeaAuto: boolean }) {
    this.hasAnthropicKey = options.hasAnthropicKey;
    this.hasOrqeaAuto = options.hasOrqeaAuto;
  }

  async resolve(): Promise<AiSource> {
    if (this.hasAnthropicKey) return { kind: "anthropic", via: "orqea_key" };
    if (this.hasOrqeaAuto) return { kind: "orqea-auto", via: "orqea_auto" };
    throw new ConfigError("Aucune source de modèle : définir ANTHROPIC_API_KEY ou ORQEA_AUTO_URL.");
  }
}

/** Variante : Orqea décide pour chaque utilisateur (route `GET /api/pod/ai-source`, à créer). */
export class OrqeaAiSourceProvider implements AiSourceProvider {
  private readonly orqea: OrqeaClient;

  constructor(orqea: OrqeaClient) {
    this.orqea = orqea;
  }

  async resolve(ctx: UserContext): Promise<AiSource> {
    const body = await this.orqea.request<{ source?: string; provider?: string; apiKey?: string }>(ctx, "getAiSource");
    if (body?.source === "user_key" && body.provider === "anthropic" && typeof body.apiKey === "string") {
      return { kind: "anthropic", via: "user_key", apiKey: body.apiKey };
    }
    if (body?.source === "orqea_key") return { kind: "anthropic", via: "orqea_key" };
    return { kind: "orqea-auto", via: "orqea_auto" };
  }
}

export interface ResolvedModel {
  provider: ModelProvider;
  model: string;
  source: AiSource["via"];
  effort?: Effort;
}

export interface ModelResolverOptions {
  sources: AiSourceProvider;
  /** Fournisseur Anthropic avec la clé du serveur. */
  anthropic?: ModelProvider;
  /** Fabrique d'un fournisseur Anthropic pour une clé d'utilisateur. */
  anthropicForKey?: (apiKey: string) => ModelProvider;
  orqeaAuto?: { provider: ModelProvider; model: string };
  /** Modèle Anthropic par défaut pour `auto` sans recommandation (`claude-sonnet-5-5`). */
  defaultAnthropicModel?: string;
}

export interface ModelRequest {
  /** `auto` ou un identifiant de modèle imposé. */
  model: string;
  recommendedModel?: string;
  effort?: Effort;
}

export class ModelResolver {
  private readonly options: ModelResolverOptions;

  constructor(options: ModelResolverOptions) {
    this.options = options;
  }

  async resolve(ctx: UserContext, request: ModelRequest): Promise<ResolvedModel> {
    const source = await this.options.sources.resolve(ctx);
    if (source.kind === "anthropic") {
      const provider =
        source.apiKey && this.options.anthropicForKey ? this.options.anthropicForKey(source.apiKey) : this.options.anthropic;
      if (!provider) throw new ConfigError("Fournisseur Anthropic non configuré.");
      const model =
        request.model === "auto"
          ? (request.recommendedModel ?? this.options.defaultAnthropicModel ?? "claude-sonnet-5-5")
          : request.model;
      return { provider, model, source: source.via, effort: request.effort };
    }
    // Orqea Auto : un agent qui impose un modèle précis ne tourne pas sur Orqea Auto.
    if (request.model !== "auto") {
      throw new ConfigError(`Cet agent exige le modèle ${request.model}, indisponible avec Orqea Auto.`);
    }
    if (!this.options.orqeaAuto) throw new ConfigError("Orqea Auto non configuré (ORQEA_AUTO_URL).");
    return { provider: this.options.orqeaAuto.provider, model: this.options.orqeaAuto.model, source: "orqea_auto" };
  }
}
