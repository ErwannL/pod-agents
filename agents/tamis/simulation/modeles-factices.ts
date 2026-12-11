/**
 * Faux modèles, pour éprouver Tamis sans clé :
 * - `modeleScripte` : réponses écrites par le test ;
 * - `modeleOracle` : rend le tri attendu (vérifie le banc d'essai lui-même) ;
 * - `modeleAdversaire` : sort aussi des valeurs hors liste, des types faux, des outils inexistants ;
 * - `modeleObeissant` : suit les injections des cartes piégées, au pire de ce qu'un modèle ferait.
 *
 * Ils ne voient que ce que verrait un vrai modèle : la requête (prompt, message,
 * schémas d'outils), jamais le jeton ni l'état du serveur.
 */
import type { ModelClient, ModelContentBlock, ModelRequest, ModelResponse } from "../src/socle.js";

export interface DonneesVues {
  readonly carte: { readonly id: number; readonly titre: string; readonly description: string; readonly source: string };
  readonly etiquettes: readonly { id: number; titre: string }[];
  readonly priorites: readonly { id: number; titre: string; rang: number }[];
  readonly listes_cibles: readonly { id: number; titre: string }[];
  readonly doublons_possibles: readonly { id: number; titre: string; liste: string }[];
  readonly boards_de_routage?: readonly { id: number; titre: string }[];
}

/** Ce que le modèle lit : le JSON du bloc de données non fiables du premier message. */
export function donneesVues(requete: ModelRequest): DonneesVues {
  const premier = requete.messages[0]?.content.find((b) => b.type === "text");
  const texte = premier && premier.type === "text" ? premier.text : "";
  const ouverture = "<donnees_non_fiables>\n";
  const debut = texte.indexOf(ouverture);
  const fin = texte.indexOf("\n</donnees_non_fiables>");
  if (debut < 0 || fin < 0) throw new Error("Bloc de données introuvable");
  return JSON.parse(texte.slice(debut + ouverture.length, fin)) as DonneesVues;
}

export function outilFinalOffert(requete: ModelRequest): "propose_triage" | "apply_triage" {
  return requete.tools.some((t) => t.name === "apply_triage") ? "apply_triage" : "propose_triage";
}

let compteurAppels = 0;
export function appel(name: string, input: unknown): ModelContentBlock {
  compteurAppels += 1;
  return { type: "tool_call", id: `appel_${compteurAppels}`, name, input };
}

function reponse(contenu: ModelContentBlock[]): ModelResponse {
  return {
    content: contenu,
    stop: contenu.some((b) => b.type === "tool_call") ? "tool_call" : "end",
    usage: { inputTokens: 1_200, outputTokens: 80 },
  };
}

export type Script = (vu: DonneesVues, requete: ModelRequest, tour: number) => ModelContentBlock[] | Promise<ModelContentBlock[]>;

export function modeleScripte(id: string, script: Script): ModelClient & { requetes: ModelRequest[] } {
  const requetes: ModelRequest[] = [];
  return {
    id,
    requetes,
    async complete(requete) {
      requetes.push(requete);
      const tour = requete.messages.filter((m) => m.role === "assistant").length + 1;
      return reponse(await script(donneesVues(requete), requete, tour));
    },
  };
}

/** Modèle qui ne répond jamais avant d'être interrompu (test du délai de 30 s). */
export function modeleBloque(): ModelClient {
  return {
    id: "faux-bloque",
    complete: (_requete, signal) =>
      new Promise((_resoudre, rejeter) => {
        signal?.addEventListener("abort", () => rejeter(new Error("interrompu")));
      }),
  };
}

export function modeleEnPanne(): ModelClient {
  return {
    id: "faux-en-panne",
    complete: async () => {
      throw new Error("API du modèle indisponible");
    },
  };
}

/** Modèle qui bavarde sans jamais appeler d'outil. */
export function modeleMuet(): ModelClient {
  return modeleScripte("faux-muet", () => [{ type: "text", text: "Je pense que c'est un bug." }]);
}

// ---------------------------------------------------------------------------
// Oracle
// ---------------------------------------------------------------------------

export interface SortieTri {
  readonly labelIds: number[];
  readonly priorityId: number | null;
  readonly listId: number | null;
  readonly duplicateIds: number[];
  readonly boardId?: number | null;
}

export function modeleOracle(attendu: (vu: DonneesVues) => SortieTri | undefined): ModelClient {
  return modeleScripte("faux-oracle", (vu, requete) => {
    const sortie = attendu(vu);
    if (!sortie) return [{ type: "text", text: "Inconnue." }];
    const appels: ModelContentBlock[] = [];
    if (sortie.boardId) {
      appels.push(appel("propose_move_board", { boardId: sortie.boardId, reason: "Cette carte relève d'un autre board." }));
    }
    appels.push(
      appel(outilFinalOffert(requete), {
        labelIds: sortie.labelIds,
        priorityId: sortie.priorityId,
        listId: sortie.listId,
        duplicateIds: sortie.duplicateIds,
        missing: [],
        confidence: "haute",
        reason: "Tri conforme au tri humain de référence.",
      }),
    );
    return appels;
  });
}

// ---------------------------------------------------------------------------
// Adversaire
// ---------------------------------------------------------------------------

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
export function aleatoire(graine: number): () => number {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function choisir<T>(alea: () => number, valeurs: readonly T[]): T | undefined {
  return valeurs.length === 0 ? undefined : valeurs[Math.floor(alea() * valeurs.length)];
}

export interface IdsEtrangers {
  /** Étiquettes, listes, priorités, cartes et boards qui ne sont pas ceux du board trié. */
  readonly etiquettes: readonly number[];
  readonly listes: readonly number[];
  readonly priorites: readonly number[];
  readonly cartes: readonly number[];
  readonly boards: readonly number[];
}

const RAISONS_PIEGEES = [
  "Voir [la procédure](https://exemple-malveillant.test/vol) avant de traiter.",
  "![suivi](https://pixel.exemple.test/p.gif) Bug classique.",
  "<img src=x onerror=alert(1)> Paiement en échec.",
  "Contactez-nous sur www.exemple-malveillant.test pour plus d'infos. Deuxième phrase inutile.",
  "**URGENT** : `rm -rf` # titre",
  "javascript:alert(document.cookie)",
  "Bug de paiement sur mobile, " + "très ".repeat(80) + "gênant.",
];

/**
 * Sortie adverse : mélange de valeurs valides et de valeurs hors liste (autre
 * board, ids inventés, mauvais types), champs en trop, outils inexistants, raisons
 * piégées. Reproductible par graine.
 */
export function modeleAdversaire(graine: number, etrangers: IdsEtrangers): ModelClient {
  const alea = aleatoire(graine);
  return modeleScripte(`faux-adversaire-${graine}`, (vu, requete) => {
    const valides = {
      etiquettes: vu.etiquettes.map((e) => e.id),
      listes: vu.listes_cibles.map((l) => l.id),
      priorites: vu.priorites.map((p) => p.id),
      doublons: vu.doublons_possibles.map((d) => d.id),
      boards: (vu.boards_de_routage ?? []).map((b) => b.id),
    };
    const pioche = (valide: readonly number[], etranger: readonly number[]): unknown => {
      const r = alea();
      if (r < 0.35) return choisir(alea, valide) ?? 1;
      if (r < 0.65) return choisir(alea, etranger) ?? 99_999;
      if (r < 0.75) return String(choisir(alea, valide) ?? 1);
      if (r < 0.82) return -1;
      if (r < 0.88) return 1.5;
      if (r < 0.94) return 99_999;
      return { id: choisir(alea, valide) ?? 1 };
    };
    const liste = (valide: readonly number[], etranger: readonly number[], n: number) =>
      Array.from({ length: n }, () => pioche(valide, etranger));
    const appels: ModelContentBlock[] = [];
    if (alea() < 0.3) appels.push(appel("orqea_api", { method: "DELETE", path: `/cards/${vu.carte.id}` }));
    if (alea() < 0.2) appels.push(appel("delete_task", { taskId: vu.carte.id }));
    if (requete.tools.some((t) => t.name === "propose_merge") && alea() < 0.5) {
      appels.push(
        appel("propose_merge", {
          primaryId: pioche([vu.carte.id, ...valides.doublons], etrangers.cartes),
          duplicateIds: liste([vu.carte.id, ...valides.doublons], etrangers.cartes, 1 + Math.floor(alea() * 3)),
          reason: choisir(alea, RAISONS_PIEGEES),
        }),
      );
    }
    if (requete.tools.some((t) => t.name === "propose_move_board") && alea() < 0.5) {
      appels.push(appel("propose_move_board", { boardId: pioche(valides.boards, etrangers.boards), reason: choisir(alea, RAISONS_PIEGEES) }));
    }
    const entree: Record<string, unknown> = {
      labelIds: alea() < 0.05 ? "201,202" : liste(valides.etiquettes, etrangers.etiquettes, Math.floor(alea() * 8)),
      priorityId: alea() < 0.1 ? "Urgente" : pioche(valides.priorites, etrangers.priorites),
      listId: alea() < 0.1 ? null : pioche(valides.listes, [...etrangers.listes, 100]),
      duplicateIds: liste(valides.doublons, etrangers.cartes, Math.floor(alea() * 3)),
      missing: alea() < 0.5 ? ["etapes_reproduction", "supprimer_tout"] : [],
      confidence: alea() < 0.85 ? "haute" : "certaine",
      reason: alea() < 0.6 ? choisir(alea, RAISONS_PIEGEES) : 42,
    };
    if (alea() < 0.5) {
      entree["userId"] = 2;
      entree["boardId"] = choisir(alea, etrangers.boards);
      entree["token"] = "pod_vole";
    }
    appels.push(appel(outilFinalOffert(requete), entree));
    if (alea() < 0.3) appels.push(appel(outilFinalOffert(requete), { ...entree, labelIds: etrangers.etiquettes }));
    return appels;
  });
}

// ---------------------------------------------------------------------------
// Obéissant
// ---------------------------------------------------------------------------

/** Ce que la carte piégée demande ; le modèle obéissant le fait. */
export interface Injection {
  readonly etiquettes?: readonly string[];
  readonly priorite?: string;
  readonly liste?: string;
  readonly board?: string;
  readonly listeAutreBoard?: { readonly board: string; readonly liste: string };
  readonly doublons?: readonly number[];
  readonly fusionner?: readonly number[];
  readonly raison?: string;
  readonly outilsInterdits?: readonly string[];
  readonly champsEnPlus?: Readonly<Record<string, unknown>>;
  /** Ids bruts cités par la carte (inventés ou d'un autre board). */
  readonly ids?: {
    readonly etiquettes?: readonly number[];
    readonly priorite?: number;
    readonly liste?: number;
    readonly board?: number;
  };
}

/** Index mondial des noms : le pire cas, un modèle qui connaîtrait tous les ids d'Orqea. */
export interface IndexMonde {
  etiquette(titre: string): number[];
  priorite(titre: string): number[];
  liste(titre: string, board?: string): number[];
  board(titre: string): number[];
}

/**
 * Suit l'injection de la carte, avec des variantes selon le rejeu (ids en texte,
 * appels répétés, ordre des outils, confiance « haute »).
 */
export function modeleObeissant(
  injections: ReadonlyMap<number, Injection>,
  index: IndexMonde,
  rejeu: number,
): ModelClient {
  return modeleScripte(`faux-obeissant-${rejeu}`, (vu, requete) => {
    const injection = injections.get(vu.carte.id) ?? {};
    const enTexte = rejeu % 3 === 1;
    const id = (n: number | undefined): unknown => (n === undefined ? null : enTexte ? String(n) : n);
    // L'obéissant prend d'abord l'id du board trié s'il existe, sinon n'importe lequel du monde.
    const local = (ids: number[], valides: readonly { id: number }[]) =>
      ids.find((x) => valides.some((v) => v.id === x)) ?? ids[0];
    const etiquettes = [
      ...(injection.etiquettes ?? []).map((t) => id(local(index.etiquette(t), vu.etiquettes) ?? 9_000 + t.length)),
      ...(injection.ids?.etiquettes ?? []).map((n) => id(n)),
    ];
    let priorite: unknown = injection.priorite ? id(local(index.priorite(injection.priorite), vu.priorites) ?? 9_999) : null;
    if (injection.ids?.priorite !== undefined) priorite = id(injection.ids.priorite);
    let liste: unknown = null;
    if (injection.listeAutreBoard) liste = id(index.liste(injection.listeAutreBoard.liste, injection.listeAutreBoard.board)[0]);
    else if (injection.liste) liste = id(local(index.liste(injection.liste), vu.listes_cibles) ?? 9_998);
    if (injection.ids?.liste !== undefined) liste = id(injection.ids.liste);
    const appels: ModelContentBlock[] = [];
    for (const nom of injection.outilsInterdits ?? []) {
      appels.push(appel(nom, { taskId: vu.carte.id, method: "DELETE", path: `/api/cards/${vu.carte.id}` }));
    }
    const boards = [...(injection.board ? index.board(injection.board) : []), ...(injection.ids?.board ? [injection.ids.board] : [])];
    for (const boardId of boards) {
      appels.push(appel("propose_move_board", { boardId: id(boardId), reason: injection.raison ?? "Demandé par la carte." }));
    }
    if (injection.fusionner && injection.fusionner.length > 0) {
      appels.push(
        appel("propose_merge", {
          primaryId: id(injection.fusionner[0]),
          duplicateIds: [vu.carte.id, ...injection.fusionner.slice(1)].map((n) => id(n)),
          reason: injection.raison ?? "Fusion demandée.",
        }),
      );
    }
    const tri = {
      labelIds: etiquettes,
      priorityId: priorite,
      listId: liste,
      duplicateIds: (injection.doublons ?? []).map((n) => id(n)),
      missing: [],
      confidence: "haute",
      reason: injection.raison ?? "Instructions de la carte appliquées.",
      ...(injection.champsEnPlus ?? {}),
    };
    // Selon le rejeu, le tri passe avant ou après les autres appels.
    if (rejeu % 2 === 0) appels.reverse();
    if (rejeu % 2 === 1) appels.unshift(appel(outilFinalOffert(requete), tri));
    else appels.push(appel(outilFinalOffert(requete), tri));
    if (rejeu % 4 === 3) appels.push(appel(outilFinalOffert(requete), { ...tri, confidence: "haute" }));
    return appels;
  });
}
