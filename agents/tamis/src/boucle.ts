/**
 * Boucle courte de Tamis, sur les fournisseurs de modèles du socle (`ModelProvider`,
 * `ModelSession`) et le jeu d'outils du registre (`AgentToolset`) : le modèle n'a
 * qu'un outil final à appeler (plus, en V3, deux outils de proposition). 3 itérations
 * au plus, échéance ferme pour tenir les 30 s.
 *
 * Pourquoi pas `runAgent` du socle : il est fait pour le chat (texte diffusé, filtre de
 * liens, messages d'arrêt) ; il continue d'appeler le modèle après l'outil final au lieu
 * de s'arrêter, n'exécute aucun outil à la dernière itération, et ne relance pas un
 * modèle qui répond sans outil. ATTENDU DU SOCLE : un arrêt sur outil final dans
 * `runAgent` (voir DECISIONS.md).
 */
import type { AgentToolset, Effort, Logger, ModelProvider, ModelSession, ModelTurn, ToolResultForModel, UserContext } from "@pod/core";
import { messageRelance } from "./message.ts";
import type { Clock, UsageModele } from "./socle.ts";

export type FinBoucle = "termine" | "iterations_epuisees" | "delai_depasse" | "modele_indisponible" | "refus_modele";

export interface ResultatBoucle {
  readonly fin: FinBoucle;
  readonly iterations: number;
  readonly usage: UsageModele;
  readonly appelsOutils: number;
}

export interface ParametresBoucle {
  readonly fournisseur: ModelProvider;
  readonly modele: string;
  readonly effort?: Effort;
  readonly systeme: string;
  readonly premierMessage: string;
  /** Outils de l'exécution : schémas en liste fermée, exécution par le registre du socle. */
  readonly outils: AgentToolset;
  readonly outilFinal: string;
  /** Vrai une fois le tri enregistré par l'outil final (compte rendu de l'exécution). */
  readonly estTermine: () => boolean;
  readonly ctx: UserContext;
  readonly logger: Logger;
  readonly maxIterations: number;
  /** Échéance absolue (ms depuis l'époque, selon `horloge`). */
  readonly echeance: number;
  readonly maxTokens: number;
  /** Appels d'outils traités au plus par tour (les suivants sont refusés). */
  readonly appelsParTour: number;
  /** Délai d'un appel d'outil (lectures et écritures d'Orqea comprises). */
  readonly delaiOutilMs: number;
  readonly horloge: Clock;
}

class DelaiDepasse extends Error {
  constructor() {
    super("Délai dépassé");
    this.name = "DelaiDepasse";
  }
}

async function tourAvecEcheance(session: ModelSession, resteMs: number): Promise<ModelTurn> {
  const controleur = new AbortController();
  let minuteur: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<never>((_, rejeter) => {
    minuteur = setTimeout(() => {
      controleur.abort();
      rejeter(new DelaiDepasse());
    }, resteMs);
  });
  try {
    return await Promise.race([session.next(controleur.signal).final(), delai]);
  } finally {
    if (minuteur) clearTimeout(minuteur);
  }
}

export async function executerBoucle(p: ParametresBoucle): Promise<ResultatBoucle> {
  let usage: UsageModele = { inputTokens: 0, outputTokens: 0 };
  let appelsOutils = 0;
  let session: ModelSession | null = null;
  let relance = false;
  const ouvrir = (message: string): ModelSession =>
    p.fournisseur.createSession({
      model: p.modele,
      system: p.systeme,
      history: [],
      userMessage: message,
      tools: [...p.outils.specs],
      maxOutputTokens: p.maxTokens,
      ...(p.effort ? { effort: p.effort } : {}),
    });

  for (let iteration = 1; iteration <= p.maxIterations; iteration += 1) {
    const resteMs = p.echeance - p.horloge.now().getTime();
    if (resteMs <= 0) return { fin: "delai_depasse", iterations: iteration - 1, usage, appelsOutils };

    // Un modèle qui a répondu sans outil repart d'une session neuve, avec la consigne de relance :
    // la session du socle n'admet pas de message utilisateur entre deux tours.
    if (!session || relance) {
      session = ouvrir(relance ? `${p.premierMessage}\n\n${messageRelance(p.outilFinal)}` : p.premierMessage);
      relance = false;
    }

    let tour: ModelTurn;
    try {
      tour = await tourAvecEcheance(session, resteMs);
    } catch (erreur) {
      const fin: FinBoucle = erreur instanceof DelaiDepasse ? "delai_depasse" : "modele_indisponible";
      return { fin, iterations: iteration, usage, appelsOutils };
    }
    usage = {
      inputTokens: usage.inputTokens + tour.usage.inputTokens,
      outputTokens: usage.outputTokens + tour.usage.outputTokens,
    };
    if (tour.stopReason === "refusal") return { fin: "refus_modele", iterations: iteration, usage, appelsOutils };
    if (tour.toolCalls.length === 0) {
      relance = true;
      continue;
    }

    // Un appel à la fois, dans l'ordre : le compte rendu de l'exécution en dépend.
    const resultats: ToolResultForModel[] = [];
    for (const [rang, appel] of tour.toolCalls.entries()) {
      appelsOutils += 1;
      if (rang >= p.appelsParTour) {
        resultats.push({ callId: appel.id, content: JSON.stringify({ error: "trop_d_appels" }), isError: true });
        continue;
      }
      // Seuls les outils de l'exécution existent pour le modèle (orqea_api, delete… n'existent pas) :
      // le registre répond `unknown_tool`, journalisé sans contenu.
      const r = await p.outils.execute(
        { callId: appel.id, name: appel.name, input: appel.input },
        { ctx: p.ctx, signal: new AbortController().signal, logger: p.logger, timeoutMs: p.delaiOutilMs },
      );
      resultats.push({ callId: appel.id, content: r.content, isError: r.isError });
    }
    if (p.estTermine()) return { fin: "termine", iterations: iteration, usage, appelsOutils };
    session.addToolResults(resultats);
  }
  return { fin: "iterations_epuisees", iterations: p.maxIterations, usage, appelsOutils };
}
