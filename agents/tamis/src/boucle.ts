/**
 * Boucle courte de Tamis : le modèle n'a qu'un outil final à appeler (plus, en V3,
 * deux outils de proposition). 3 itérations au plus, échéance ferme pour tenir les
 * 30 s. Elle sera remplacée par `runAgent` du socle quand celui-ci saura s'arrêter
 * sur un outil final (voir DECISIONS.md).
 */
import { messageRelance } from "./message.js";
import type {
  Clock,
  ModelClient,
  ModelContentBlock,
  ModelMessage,
  ModelResponse,
  ModelUsage,
  ToolDeclaration,
  ToolEnv,
} from "./socle.js";

export type FinBoucle = "termine" | "iterations_epuisees" | "delai_depasse" | "modele_indisponible" | "refus_modele";

export interface ResultatBoucle {
  readonly fin: FinBoucle;
  readonly iterations: number;
  readonly usage: ModelUsage;
  readonly appelsOutils: number;
}

export interface TraceOutil {
  readonly outil: string;
  readonly ok: boolean;
  readonly erreur?: string;
  readonly dureeMs: number;
}

export interface ParametresBoucle {
  readonly modele: ModelClient;
  readonly systeme: string;
  readonly premierMessage: string;
  readonly outils: readonly ToolDeclaration[];
  readonly outilFinal: string;
  readonly env: Omit<ToolEnv, "signal">;
  readonly maxIterations: number;
  /** Échéance absolue (ms depuis l'époque). */
  readonly echeance: number;
  readonly maxTokens: number;
  readonly horloge: Clock;
  readonly tracer: (trace: TraceOutil) => void;
}

/** Appels d'outils traités au plus par tour (les suivants sont refusés). */
const APPELS_PAR_TOUR = 4;

class DelaiDepasse extends Error {
  constructor() {
    super("Délai dépassé");
    this.name = "DelaiDepasse";
  }
}

async function appelerAvecEcheance(
  modele: ModelClient,
  requete: Parameters<ModelClient["complete"]>[0],
  resteMs: number,
): Promise<ModelResponse> {
  const controleur = new AbortController();
  let minuteur: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<never>((_, rejeter) => {
    minuteur = setTimeout(() => {
      controleur.abort();
      rejeter(new DelaiDepasse());
    }, resteMs);
  });
  try {
    return await Promise.race([modele.complete(requete, controleur.signal), delai]);
  } finally {
    if (minuteur) clearTimeout(minuteur);
  }
}

function resumeResultat(resultat: Awaited<ReturnType<ToolDeclaration["handler"]>>): string {
  if (resultat.ok) return JSON.stringify({ ok: true, resultat: resultat.data });
  return JSON.stringify({ ok: false, erreur: resultat.error, message: resultat.message ?? "" });
}

export async function executerBoucle(p: ParametresBoucle): Promise<ResultatBoucle> {
  const messages: ModelMessage[] = [{ role: "user", content: [{ type: "text", text: p.premierMessage }] }];
  const definitions = p.outils.map((o) => ({ name: o.name, description: o.description, inputSchema: o.schema }));
  const reussis = new Set<string>();
  let usage: ModelUsage = { inputTokens: 0, outputTokens: 0 };
  let appelsOutils = 0;

  for (let iteration = 1; iteration <= p.maxIterations; iteration += 1) {
    const resteMs = p.echeance - p.horloge.now().getTime();
    if (resteMs <= 0) return { fin: "delai_depasse", iterations: iteration - 1, usage, appelsOutils };

    let reponse: ModelResponse;
    try {
      reponse = await appelerAvecEcheance(
        p.modele,
        // Copie : la requête remise au client ne doit pas changer quand l'historique s'allonge.
        { system: p.systeme, messages: [...messages], tools: definitions, maxTokens: p.maxTokens },
        resteMs,
      );
    } catch (erreur) {
      const fin: FinBoucle = erreur instanceof DelaiDepasse ? "delai_depasse" : "modele_indisponible";
      return { fin, iterations: iteration, usage, appelsOutils };
    }
    usage = {
      inputTokens: usage.inputTokens + reponse.usage.inputTokens,
      outputTokens: usage.outputTokens + reponse.usage.outputTokens,
    };
    if (reponse.stop === "refusal") return { fin: "refus_modele", iterations: iteration, usage, appelsOutils };

    const appels = reponse.content.filter(
      (b): b is Extract<ModelContentBlock, { type: "tool_call" }> => b.type === "tool_call",
    );
    messages.push({ role: "assistant", content: reponse.content });
    if (appels.length === 0) {
      messages.push({ role: "user", content: [{ type: "text", text: messageRelance(p.outilFinal) }] });
      continue;
    }

    const resultats: ModelContentBlock[] = [];
    for (const [rang, appel] of appels.entries()) {
      appelsOutils += 1;
      const outil = p.outils.find((o) => o.name === appel.name);
      const debut = p.horloge.now().getTime();
      let contenu: string;
      let erreur = false;
      if (rang >= APPELS_PAR_TOUR) {
        contenu = JSON.stringify({ ok: false, erreur: "trop_d_appels" });
        erreur = true;
      } else if (!outil) {
        // Seuls les outils remis au modèle existent pour lui (orqea_api, delete… n'existent pas).
        contenu = JSON.stringify({ ok: false, erreur: "outil_inconnu", disponibles: definitions.map((d) => d.name) });
        erreur = true;
        p.tracer({ outil: "inconnu", ok: false, erreur: "outil_inconnu", dureeMs: 0 });
      } else if (reussis.has(outil.name)) {
        contenu = JSON.stringify({ ok: false, erreur: "deja_appele" });
        erreur = true;
      } else {
        let resultat: Awaited<ReturnType<ToolDeclaration["handler"]>>;
        try {
          resultat = await outil.handler(appel.input, p.env);
        } catch {
          resultat = { ok: false, error: "unavailable", message: "Erreur interne de l'outil." };
        }
        if (resultat.ok) reussis.add(outil.name);
        contenu = resumeResultat(resultat);
        erreur = !resultat.ok;
        p.tracer({
          outil: outil.name,
          ok: resultat.ok,
          ...(resultat.ok ? {} : { erreur: resultat.error }),
          dureeMs: p.horloge.now().getTime() - debut,
        });
      }
      resultats.push({ type: "tool_result", callId: appel.id, content: contenu, isError: erreur });
    }
    if (reussis.has(p.outilFinal)) {
      return { fin: "termine", iterations: iteration, usage, appelsOutils };
    }
    messages.push({ role: "user", content: resultats });
  }
  return { fin: "iterations_epuisees", iterations: p.maxIterations, usage, appelsOutils };
}
