// Liens vers Orqea (cahier Kéa « Sources » ; SEC-10).
//
// Le Pod calcule lui-même l'adresse de chaque carte citée (il ne recopie pas une URL venue d'une
// donnée). Le front intercepte les liens du domaine d'Orqea et ouvre la carte par `openBoard()`,
// seule porte d'entrée d'un board (phrase de passe).
//
// Question ouverte : le format exact de l'adresse d'une carte dans le front d'Orqea n'est pas
// documenté ici. Valeur par défaut : `{origin}/boards/{boardId}?card={taskId}`, réglable par
// `ORQEA_CARD_URL_TEMPLATE` sans changer le code.

export const DEFAULT_CARD_URL_TEMPLATE = "{origin}/boards/{boardId}?card={taskId}";
export const DEFAULT_BOARD_URL_TEMPLATE = "{origin}/boards/{boardId}";

export interface LinkPolicyOptions {
  /** Origine publique d'Orqea, ex. `https://orqea.dev`. */
  publicOrigin: string;
  cardUrlTemplate?: string;
  boardUrlTemplate?: string;
  /** Autres hôtes d'Orqea dont les liens restent cliquables (ex. `www.orqea.dev`). */
  extraAllowedHosts?: readonly string[];
}

export interface LinkPolicy {
  readonly origin: string;
  cardUrl(boardId: string | number | null | undefined, taskId: string | number): string;
  boardUrl(boardId: string | number): string;
  /** Vrai si le lien peut rester cliquable (domaine d'Orqea, en https/http). */
  isAllowed(url: string): boolean;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function createLinkPolicy(options: LinkPolicyOptions): LinkPolicy {
  const originUrl = new URL(options.publicOrigin);
  const origin = originUrl.origin;
  const hosts = new Set([originUrl.host.toLowerCase(), ...(options.extraAllowedHosts ?? []).map((h) => h.toLowerCase())]);
  const cardTpl = options.cardUrlTemplate ?? DEFAULT_CARD_URL_TEMPLATE;
  const boardTpl = options.boardUrlTemplate ?? DEFAULT_BOARD_URL_TEMPLATE;

  const fill = (tpl: string, values: Record<string, string>) =>
    tpl.replace(/\{(origin|boardId|taskId)\}/g, (_m, k: string) => values[k] ?? "");

  const safeId = (v: string | number | null | undefined): string => {
    const s = v === null || v === undefined ? "" : String(v);
    return ID.test(s) ? encodeURIComponent(s) : "";
  };

  return {
    origin,
    cardUrl: (boardId, taskId) => fill(cardTpl, { origin, boardId: safeId(boardId), taskId: safeId(taskId) }),
    boardUrl: (boardId) => fill(boardTpl, { origin, boardId: safeId(boardId), taskId: "" }),
    isAllowed: (raw) => {
      try {
        const u = new URL(raw);
        return (u.protocol === "https:" || u.protocol === "http:") && hosts.has(u.host.toLowerCase());
      } catch {
        return false;
      }
    },
  };
}
