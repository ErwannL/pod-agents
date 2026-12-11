/**
 * Adaptateur de l'API Claude (evals), sans réseau : un faux client du SDK
 * enregistre les requêtes et rend des réponses écrites à la main.
 */
import Anthropic from "@anthropic-ai/sdk";
import { creerEnvironnement } from "../simulation/environnement.js";
import {
  BETA_REPLIS,
  creerModeleAnthropic,
  estErreurFatale,
  type ClientMessages,
} from "../simulation/modele-anthropic.js";
import { donneesVues } from "../simulation/modeles-factices.js";
import { delegationTamis } from "../simulation/monde-demo.js";
import type { ModelRequest } from "../src/socle.js";
import { nouvelleCarte } from "./aides.js";

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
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
    stop_details: null,
    usage: { input_tokens: 900, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 100 },
  } as unknown as Reponse;
}

function fauxClient(reponses: ((p: Params) => Reponse)[]): ClientMessages & { appels: { params: Params; signal?: AbortSignal }[] } {
  const appels: { params: Params; signal?: AbortSignal }[] = [];
  return {
    appels,
    beta: {
      messages: {
        async create(params, options) {
          // Copie profonde : la requête telle qu'envoyée, même si l'historique change ensuite.
          appels.push({ params: structuredClone(params), ...(options?.signal ? { signal: options.signal } : {}) });
          const suivante = reponses[appels.length - 1];
          if (!suivante) throw new Error("plus de réponse");
          return suivante(params);
        },
      },
    },
  };
}

const REQUETE: ModelRequest = {
  system: "Tu es Tamis.",
  messages: [{ role: "user", content: [{ type: "text", text: "Trie cette carte." }] }],
  tools: [{ name: "propose_triage", description: "Propose un tri.", inputSchema: { type: "object", properties: {} } }],
  maxTokens: 4_096,
};

const REFLEXION = { type: "thinking", thinking: "", signature: "sig_abc" };

describe("Adaptateur de l'API Claude", () => {
  it("construit la requête : effort explicite, replis côté serveur, ni thinking ni tool_choice", async () => {
    const client = fauxClient([() => reponse([{ type: "text", text: "ok", citations: null }], "end_turn")]);
    const modele = creerModeleAnthropic({ client });
    const signal = new AbortController().signal;
    const r = await modele.complete(REQUETE, signal);
    const { params } = client.appels[0]!;
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 4_096,
      system: "Tu es Tamis.",
      output_config: { effort: "medium" },
      betas: [BETA_REPLIS],
      fallbacks: "default",
      tools: [{ name: "propose_triage", description: "Propose un tri.", input_schema: { type: "object", properties: {} } }],
    });
    expect(params).not.toHaveProperty("thinking");
    expect(params).not.toHaveProperty("tool_choice");
    expect(client.appels[0]!.signal).toBe(signal);
    expect(r).toEqual({ content: [{ type: "text", text: "ok" }], stop: "end", usage: { inputTokens: 1_000, outputTokens: 120 } });
    expect(modele.id).toBe("claude-opus-5-5");
  });

  it("sans replis : ni bêta ni `fallbacks` ; modèle et effort réglables", async () => {
    const client = fauxClient([() => reponse([], "end_turn")]);
    await creerModeleAnthropic({ client, replis: false, modele: "claude-haiku-5-5", effort: "low" }).complete(REQUETE);
    const { params } = client.appels[0]!;
    expect(params).not.toHaveProperty("betas");
    expect(params).not.toHaveProperty("fallbacks");
    expect(params).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "low" } });
  });

  it("rend les appels d'outils et renvoie au tour suivant les blocs bruts, réflexion comprise", async () => {
    const premier = [
      REFLEXION,
      { type: "text", text: "Je trie.", citations: null },
      { type: "tool_use", id: "toolu_1", name: "propose_triage", input: { labelIds: [201] } },
    ];
    const client = fauxClient([() => reponse(premier, "tool_use"), () => reponse([], "end_turn")]);
    const modele = creerModeleAnthropic({ client });
    const r1 = await modele.complete(REQUETE);
    expect(r1.stop).toBe("tool_call");
    expect(r1.content).toEqual([
      { type: "text", text: "Je trie." },
      { type: "tool_call", id: "toolu_1", name: "propose_triage", input: { labelIds: [201] } },
    ]);
    await modele.complete({
      ...REQUETE,
      messages: [
        ...REQUETE.messages,
        { role: "assistant", content: r1.content },
        { role: "user", content: [{ type: "tool_result", callId: "toolu_1", content: "{\"ok\":false}", isError: true }] },
      ],
    });
    const messages = client.appels[1]!.params.messages;
    expect(messages[1]).toEqual({ role: "assistant", content: premier });
    expect(messages[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "{\"ok\":false}", is_error: true }],
    });
  });

  it("après un repli en cours de réponse, ignore réflexion et appels d'avant le bloc `fallback`", async () => {
    const contenu = [
      REFLEXION,
      { type: "tool_use", id: "toolu_avant", name: "propose_triage", input: {} },
      { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" }, trigger: { type: "refusal" } },
      { type: "tool_use", id: "toolu_apres", name: "propose_triage", input: {} },
    ];
    const client = fauxClient([() => reponse(contenu, "tool_use"), () => reponse([], "end_turn")]);
    const modele = creerModeleAnthropic({ client });
    const r = await modele.complete(REQUETE);
    expect(r.content.map((b) => (b.type === "tool_call" ? b.id : b.type))).toEqual(["toolu_apres"]);
    await modele.complete({ ...REQUETE, messages: [...REQUETE.messages, { role: "assistant", content: r.content }] });
    expect(client.appels[1]!.params.messages[1]).toEqual({ role: "assistant", content: contenu.slice(2) });
  });

  it("traduit les raisons d'arrêt", async () => {
    const arrets: [string, string][] = [
      ["end_turn", "end"],
      ["tool_use", "tool_call"],
      ["max_tokens", "max_tokens"],
      ["model_context_window_exceeded", "max_tokens"],
      ["refusal", "refusal"],
      ["pause_turn", "end"],
    ];
    const client = fauxClient(arrets.map(([raison]) => () => reponse([], raison)));
    const modele = creerModeleAnthropic({ client });
    for (const [, attendu] of arrets) expect((await modele.complete(REQUETE)).stop).toBe(attendu);
  });

  it("garde les erreurs de l'API et reconnaît celles qui rendent l'eval inutile", async () => {
    const erreur = new Anthropic.AuthenticationError(401, undefined, "clé invalide", new Headers());
    const client: ClientMessages = {
      beta: {
        messages: {
          create: async () => {
            throw erreur;
          },
        },
      },
    };
    const modele = creerModeleAnthropic({ client });
    await expect(modele.complete(REQUETE)).rejects.toBe(erreur);
    expect(modele.erreurs).toEqual([erreur]);
    expect(estErreurFatale(erreur)).toBe(true);
    expect(estErreurFatale(new Anthropic.RateLimitError(429, undefined, "trop vite", new Headers()))).toBe(false);
  });

  it("branché sur Tamis : un tri complet passe par l'adaptateur (V1)", async () => {
    const client = fauxClient([
      (params) => {
        const vu = donneesVues({
          system: "",
          tools: [],
          maxTokens: 1,
          messages: [{ role: "user", content: [{ type: "text", text: String((params.messages[0]!.content as { text: string }[])[0]!.text) }] }],
        });
        const bug = vu.etiquettes.find((e) => e.titre === "Bug")!.id;
        return reponse(
          [
            REFLEXION,
            {
              type: "tool_use",
              id: "toolu_tri",
              name: "propose_triage",
              input: {
                labelIds: [bug],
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
      },
    ]);
    const env = creerEnvironnement({ modele: creerModeleAnthropic({ client }) });
    delegationTamis(env.orqea);
    const { carte, evenement } = nouvelleCarte(env);
    const issue = await env.tamis.traiterEvenement(env.ctxDelegue("del_paul_produit"), evenement);
    expect(issue).toMatchObject({ statut: "trie", issue: "suggere" });
    const [s] = await env.stockage.suggestions.parCarte(carte.id);
    expect(s?.etiquettes.map((e) => e.titre)).toEqual(["Bug"]);
    expect(client.appels[0]!.params.tools?.map((t) => ("name" in t ? t.name : ""))).toContain("propose_triage");
  });
});
