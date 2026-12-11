/**
 * Modèle de l'eval de Tamis : l'adaptateur Anthropic du socle (`createAnthropicProvider`
 * de `@pod/core`), éprouvé sans réseau. Un faux client du SDK enregistre les requêtes
 * et rend des réponses écrites à la main.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages";
import { ModelError } from "@pod/core";
import { describe, expect, it } from "vitest";
import {
  estErreurFatale,
  lireOptions,
  modeleReel,
  surveillerModele,
  type OptionsEval,
} from "../../../../evals/tamis/executer.ts";
import { nouvelleCarte } from "../aides.ts";
import { creerEnvironnement } from "../simulation/environnement.ts";
import { donneesVues, modeleEnPanne } from "../simulation/modeles-factices.ts";
import { delegationTamis } from "../simulation/monde-demo.ts";

type Params = BetaMessageStreamParams;
type Reponse = Anthropic.Beta.Messages.BetaMessage;

function reponse(content: unknown[], stop_reason: string): Reponse {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 900, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 100 },
  } as unknown as Reponse;
}

/** Faux client du SDK : `beta.messages.stream`, seul appel de l'adaptateur du socle. */
function fauxClient(reponses: ((p: Params) => Reponse | Error)[]) {
  const appels: { params: Params; signal: AbortSignal | undefined }[] = [];
  const client = {
    beta: {
      messages: {
        stream(params: Params, options?: { signal?: AbortSignal }) {
          // Copie profonde : la requête telle qu'envoyée, même si l'historique change ensuite.
          appels.push({ params: structuredClone(params), signal: options?.signal });
          const suivante = reponses[appels.length - 1];
          const resultat = suivante ? suivante(params) : new Error("plus de réponse");
          return {
            async *[Symbol.asyncIterator]() {},
            finalMessage: async () => {
              if (resultat instanceof Error) throw resultat;
              return resultat;
            },
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, appels };
}

function options(vars: Record<string, string> = {}): OptionsEval {
  const o = lireOptions([], vars);
  if ("erreur" in o) throw new Error(o.erreur);
  return o;
}

/** Réponse d'un modèle qui trie la carte : étiquette « Bug », appel de l'outil final offert. */
function trier(params: Params): Reponse {
  const premier = params.messages[0];
  const texte = typeof premier?.content === "string" ? premier.content : "";
  const vu = donneesVues({ message: texte });
  const bug = vu.etiquettes.find((e) => e.titre === "Bug")?.id;
  const outil = params.tools?.map((t) => ("name" in t ? t.name : "")).find((n) => n.endsWith("_triage")) ?? "propose_triage";
  return reponse(
    [
      { type: "thinking", thinking: "", signature: "sig_abc" },
      {
        type: "tool_use",
        id: "toolu_tri",
        name: outil,
        input: {
          taskId: vu.carte.id,
          labelIds: bug === undefined ? [] : [bug],
          priorityId: null,
          listId: null,
          duplicateIds: [],
          missing: [],
          confidence: "haute",
          reason: "Dysfonctionnement signalé par un client.",
        },
      },
    ],
    "tool_use",
  );
}

async function trierAvec(vars: Record<string, string>, reponses: ((p: Params) => Reponse | Error)[]) {
  const { client, appels } = fauxClient(reponses);
  const eval_ = modeleReel(options(vars), client);
  const env = creerEnvironnement({ modele: eval_.modele, nomModele: eval_.nom, ...(eval_.effort ? { effort: eval_.effort } : {}) });
  delegationTamis(env.orqea);
  const { carte, evenement } = nouvelleCarte(env);
  const issue = await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
  return { env, carte, issue, appels, eval_ };
}

describe("Modèle de l'eval : adaptateur Anthropic du socle", () => {
  it("branché sur Tamis : un tri complet passe par l'adaptateur du socle (V1)", async () => {
    const { env, carte, issue, appels } = await trierAvec({}, [trier]);
    expect(issue).toMatchObject({ statut: "trie", issue: "suggere" });
    const [s] = await env.stockage.suggestions.parCarte(carte.id);
    expect(s?.etiquettes.map((e) => e.titre)).toEqual(["Bug"]);
    expect(appels).toHaveLength(1);
    const { params, signal } = appels[0]!;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect(params).not.toHaveProperty("thinking");
    expect(params).not.toHaveProperty("tool_choice");
  });

  it("le modèle ne voit que les schémas en liste fermée de cette carte, sans identité ni jeton", async () => {
    const { carte, appels } = await trierAvec({}, [trier]);
    const outils = (appels[0]!.params.tools ?? []).flatMap((t) => ("input_schema" in t ? [t] : []));
    // V1 : propositions seulement, jamais l'écriture déléguée.
    expect(outils.map((t) => t.name)).toContain("propose_triage");
    expect(outils.map((t) => t.name)).not.toContain("apply_triage");
    for (const outil of outils) {
      expect(JSON.stringify(outil.input_schema), outil.name).toContain(`"taskId":{"type":"integer","enum":[${carte.id}]`);
    }
    const schema = JSON.stringify(outils);
    expect(schema).not.toMatch(/userId|ownerId|token|pod_/);
    expect(JSON.stringify(appels[0]!.params.messages)).not.toMatch(/pod_[ud]/);
  });

  it("sans replis, modèle et effort réglables : ni bêta ni `fallbacks`", async () => {
    const { appels } = await trierAvec({ TAMIS_EVAL_REPLIS: "0", TAMIS_EVAL_MODELE: "claude-haiku-5-5", TAMIS_EVAL_EFFORT: "low" }, [trier]);
    const { params } = appels[0]!;
    expect(params).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "low" } });
    expect(params).not.toHaveProperty("betas");
    expect(params).not.toHaveProperty("fallbacks");
  });

  it("une clé refusée arrête l'eval : erreur gardée et reconnue fatale", async () => {
    const refus = new Anthropic.AuthenticationError(401, undefined, "clé invalide", new Headers());
    const { issue, eval_ } = await trierAvec({}, [() => refus]);
    expect(issue.statut).not.toBe("trie");
    expect(eval_.erreurFatale()).toMatch(/^auth : /);
  });

  it("un modèle inconnu (404) est fatal ; une limite de débit ne l'est pas", async () => {
    const inconnu = await trierAvec({}, [() => Anthropic.APIError.generate(404, { type: "error" }, "modèle inconnu", new Headers())]);
    expect(inconnu.eval_.erreurFatale()).toMatch(/\(404\)/);
    const debit = await trierAvec({}, [
      () => new Anthropic.RateLimitError(429, undefined, "trop vite", new Headers()),
      () => new Anthropic.RateLimitError(429, undefined, "trop vite", new Headers()),
    ]);
    expect(debit.eval_.erreurFatale()).toBeUndefined();
  });

  it("reconnaît les erreurs qui rendent l'eval inutile", () => {
    expect(estErreurFatale(new ModelError("auth", "Clé du modèle refusée."))).toBe(true);
    expect(estErreurFatale(new ModelError("invalid_request", "Requête refusée par le modèle."))).toBe(true);
    expect(estErreurFatale(new ModelError("unavailable", "Modèle indisponible (404)."))).toBe(true);
    expect(estErreurFatale(new ModelError("unavailable", "Modèle indisponible (503)."))).toBe(false);
    expect(estErreurFatale(new ModelError("rate_limited", "Limite de débit du modèle atteinte."))).toBe(false);
    expect(estErreurFatale(new Error("autre"))).toBe(false);
  });

  it("surveille n'importe quel fournisseur du socle sans changer ses réponses", async () => {
    const eval_ = surveillerModele(modeleEnPanne(), "faux", "medium");
    const env = creerEnvironnement({ modele: eval_.modele, nomModele: eval_.nom });
    delegationTamis(env.orqea);
    const { evenement } = nouvelleCarte(env);
    const issue = await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    expect(issue.statut).not.toBe("trie");
    // Panne passagère : pas fatale, l'eval continue.
    expect(eval_.erreurFatale()).toBeUndefined();
    expect(eval_.modele.id).toBe(modeleEnPanne().id);
  });
});
