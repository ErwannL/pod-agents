/** Lien vers une carte. */
export function cardUrl(baseUrl, boardId, cardId) {
  const base = String(baseUrl).replace(/\/+$/, "");
  return `${base}/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`;
}
