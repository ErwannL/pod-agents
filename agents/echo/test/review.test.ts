/**
 * Vérificateur branché sur le crochet `reviewAnswer` du socle : en conversation, `runAgent` relit
 * la réponse finale d'Écho et ajoute un avertissement quand un chiffre, un lien ou une source ne
 * vient pas des outils. Testé par la vraie boucle, avec un modèle scripté et le faux Orqea.
 */

import { fileURLToPath } from "node:url";
import {
  createScriptedProvider,
  loadAgent,
  runAgent,
  type AgentEvent,
  type LoadedAgent,
  type RunResult,
  type ScriptStep,
  type ScriptedRequest,
} from "@pod/core";
import type { CollectActivityData } from "@pod/tools";
import { beforeAll, describe, expect, it } from "vitest";
import { renderReferenceReport } from "../../../evals/echo/reference-report.ts";
import echo from "../agent.ts";
import { reviewEchoAnswer } from "../src/review.ts";
import { ALICE, NOW, ORIGIN, WEEK, contextFor, echoToolset, fakeFor, url } from "./helpers.ts";

let agent: LoadedAgent;
beforeAll(async () => {
  agent = await loadAgent(echo, fileURLToPath(new URL("../", import.meta.url)));
});

const collectWeek: ScriptStep = { toolCalls: [{ name: "collect_activity", input: WEEK }] };

function reference(req: ScriptedRequest): string {
  const result = req.toolResults.find((r) => !r.isError);
  if (!result) throw new Error("aucun résultat d'outil reçu");
  return renderReferenceReport(JSON.parse(result.content) as CollectActivityData, "Compte rendu");
}

async function chat(steps: ScriptStep[]): Promise<{ result: RunResult; events: AgentEvent[] }> {
  const fake = fakeFor();
  const run = runAgent({
    agent,
    ctx: contextFor(ALICE.token),
    input: "Modèle : Semaine",
    toolset: echoToolset(fake),
    model: { provider: createScriptedProvider(steps), model: "scripte" },
    linkPolicy: fake.links,
    now: () => NOW,
  });
  const events: AgentEvent[] = [];
  for (;;) {
    const step = await run.next();
    if (step.done) return { result: step.value, events };
    events.push(step.value);
  }
}

describe("relecture de la réponse finale (reviewAnswer)", () => {
  it("est branchée sur l'agent", () => {
    expect(agent.reviewAnswer).toBe(reviewEchoAnswer);
  });

  it("laisse passer un texte vérifié, sans avertissement", async () => {
    let good = "";
    const { result, events } = await chat([
      collectWeek,
      (req) => {
        good = reference(req);
        return { text: good };
      },
    ]);
    expect(result.outcome).toBe("completed");
    expect(result.text).toBe(good);
    expect(events.filter((e) => e.type === "review")).toEqual([]);
  });

  it("ajoute l'avertissement à un texte qui invente un chiffre, et journalise le code sans contenu", async () => {
    let draft = "";
    const { result, events } = await chat([
      collectWeek,
      (req) => {
        draft = `${reference(req)}\n\nSoit 42 % de plus que la semaine dernière.`;
        return { text: draft };
      },
    ]);
    expect(events.filter((e) => e.type === "review")).toEqual([{ type: "review", issues: ["unknown_number"] }]);
    expect(result.text.startsWith(draft)).toBe(true);
    expect(result.text).toMatch(/Écho n'a pas pu vérifier un point de ce texte : relisez-le avant de le diffuser\./);
    expect(result.text).toContain("Nombre absent des faits collectés : 42");
  });

  it("repère un lien extérieur, même neutralisé par le filtre de sortie du socle", async () => {
    const { result, events } = await chat([
      collectWeek,
      (req) => ({ text: `${reference(req)}\n\nVoir [l'offre](https://evil.example/promo).` }),
    ]);
    const review = events.find((e) => e.type === "review");
    expect(review && review.type === "review" && review.issues).toContain("foreign_link");
    expect(result.text).not.toContain("](https://evil.example");
  });

  it("n'intervient pas après un arrêt du socle", async () => {
    const { result, events } = await chat([{ stopReason: "refusal", text: "" }]);
    expect(result.outcome).toBe("refusal");
    expect(events.filter((e) => e.type === "review")).toEqual([]);
  });
});

describe("reviewEchoAnswer", () => {
  const collected = {
    name: "collect_activity",
    isError: false,
    content: JSON.stringify({ boards: [{ id: "42", url: `${ORIGIN}/boards/42` }], cards: [], facts: [], totals: { facts: 3 } }),
  };
  const answer = (text: string, toolResults: (typeof collected)[] = [], input = "Modèle : Semaine") => ({
    text,
    toolResults,
    locale: "fr",
    input,
    publicOrigin: ORIGIN,
  });

  it("prend l'origine publique donnée par le socle, même sans aucun lien dans les résultats d'outils", () => {
    // Une carte jamais collectée reste une source non vérifiée, mais ce n'est pas un lien extérieur.
    const review = reviewEchoAnswer(answer(`Voir [la carte](${url("101")}).`));
    expect(review.issues).toContain("uncollected_link");
    expect(review.issues).not.toContain("foreign_link");
    expect(review.append).toBeDefined();
  });

  it("repère un lien hors de l'origine publique d'Orqea", () => {
    const review = reviewEchoAnswer(answer("Voir [la carte](https://orqea.evil.example/boards/42?card=101).", [collected]));
    expect(review.issues).toContain("foreign_link");
  });

  it("admet un nombre qui vient de la demande de l'utilisateur", () => {
    const text = "Votre objectif était de 49 cartes.";
    expect(reviewEchoAnswer(answer(text, [collected])).issues).toContain("unknown_number");
    expect(reviewEchoAnswer(answer(text, [collected], "Précision de l'utilisateur : notre objectif était de 49 cartes"))).toEqual({});
  });

  it("ne rend rien pour un texte sans écart", () => {
    expect(reviewEchoAnswer(answer("Bonjour, que puis-je faire pour vous ?"))).toEqual({});
  });
});
