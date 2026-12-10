/**
 * Rédacteur de référence, déterministe et sans modèle : il écrit, à partir du résultat de
 * `collect_activity`, le texte qu'on attend d'Écho (format du cahier). Il sert à vérifier que
 * le vérificateur accepte un texte conforme sur les 20 périodes de démo, puis qu'il refuse
 * chacune de ses altérations ; il montre aussi le format attendu.
 */

import type {
  ActivityCard,
  ActivityFact,
  ActivityFactType,
  CollectActivityData,
} from "../../packages/tools/src/collect_activity.js";

const plural = (n: number, singular: string, pluralForm: string): string => (n > 1 ? pluralForm : singular);

const KEY_POINTS: ReadonlyArray<[keyof CollectActivityData["totals"], (n: number) => string]> = [
  ["cardsCompleted", (n) => `${n} ${plural(n, "carte terminée", "cartes terminées")}.`],
  ["cardsCreated", (n) => `${n} ${plural(n, "carte créée", "cartes créées")}.`],
  ["cardsMoved", (n) => `${n} ${plural(n, "carte déplacée", "cartes déplacées")}.`],
  ["comments", (n) => `${n} ${plural(n, "commentaire", "commentaires")}.`],
  ["cardsOverdue", (n) => `${n} ${plural(n, "carte en retard", "cartes en retard")}.`],
  ["checklistItemsCompleted", (n) => `${n} ${plural(n, "élément de checklist coché", "éléments de checklist cochés")}.`],
  ["cardsArchived", (n) => `${n} ${plural(n, "carte archivée", "cartes archivées")}.`],
];

const GROUP_LABELS: Readonly<Record<ActivityFactType, string>> = {
  card_created: "créations",
  card_completed: "cartes terminées",
  card_moved: "arrivées dans la liste",
  card_commented: "commentaires",
  checklist_items_completed: "éléments de checklist cochés",
  card_archived: "archivages",
  card_overdue: "cartes en retard",
};

function describeFact(fact: ActivityFact, listName: (id: string | undefined) => string): string {
  switch (fact.type) {
    case "card_created":
      return "créée";
    case "card_completed":
      return "terminée";
    case "card_moved": {
      const base = `déplacée de ${listName(fact.fromListId)} vers ${listName(fact.toListId)}`;
      return fact.count > 1 ? `${base} (${fact.count} fois)` : base;
    }
    case "card_commented":
      return `${fact.count} ${plural(fact.count, "commentaire", "commentaires")}`;
    case "checklist_items_completed":
      return `${fact.count} ${plural(fact.count, "élément de checklist coché", "éléments de checklist cochés")}`;
    case "card_archived":
      return "archivée";
    case "card_overdue":
      return "échéance dépassée";
  }
}

const link = (card: ActivityCard): string => `[${card.title}](${card.url})`;

export function renderReferenceReport(data: CollectActivityData, title: string): string {
  const footer = data.notices.filter((n) => !/Rien n'a bougé|Nothing moved/.test(n));
  if (data.requestedBoardEncrypted || data.empty) return data.notices.join(" ");

  const lists = new Map(data.lists.map((l) => [l.id, l]));
  const boards = new Map(data.boards.map((b) => [b.id, b]));
  const cards = new Map(data.cards.map((c) => [c.id, c]));
  const listName = (id: string | undefined): string => (id ? (lists.get(id)?.name ?? "une autre liste") : "une autre liste");
  const sectionName = (boardId: string, listId: string): string =>
    data.scope === "all_boards" ? `${boards.get(boardId)?.name ?? ""} — ${listName(listId)}` : listName(listId);

  const lines = [`# ${title}`, "", "## Points clés"];
  const points = KEY_POINTS.filter(([key]) => data.totals[key] > 0).slice(0, 5);
  for (const [key, render] of points) lines.push(`- ${render(data.totals[key])}`);
  lines.push("", "## Détail");

  if (data.mode === "grouped") {
    for (const group of data.groups) {
      const examples = group.cardIds
        .slice(0, 3)
        .map((id) => cards.get(id))
        .filter((c): c is ActivityCard => c !== undefined)
        .map(link)
        .join(", ");
      lines.push(`### ${sectionName(group.boardId, group.listId)}`);
      lines.push(
        `- ${group.count} ${GROUP_LABELS[group.type]} sur ${group.cardCount} ${plural(group.cardCount, "carte", "cartes")}, par exemple ${examples}.`,
      );
    }
  } else {
    // Une section par liste (liste d'arrivée pour un déplacement), une puce par carte.
    const sections = new Map<string, { boardId: string; listId: string; byCard: Map<string, string[]> }>();
    for (const fact of data.facts) {
      const card = cards.get(fact.cardId);
      if (!card) continue;
      const listId = card.listId;
      const key = `${card.boardId}|${listId}`;
      let section = sections.get(key);
      if (!section) {
        section = { boardId: card.boardId, listId, byCard: new Map() };
        sections.set(key, section);
      }
      const parts = section.byCard.get(card.id) ?? [];
      parts.push(describeFact(fact, listName));
      section.byCard.set(card.id, parts);
    }
    for (const section of sections.values()) {
      lines.push(`### ${sectionName(section.boardId, section.listId)}`);
      for (const [cardId, parts] of section.byCard) {
        const card = cards.get(cardId) as ActivityCard;
        const prs = card.pullRequests.map((pr) => `PR #${pr.number}`).join(", ");
        lines.push(`- ${link(card)} — ${parts.join(" ; ")}${prs ? ` ; ${prs}` : ""}.`);
      }
    }
  }

  if (footer.length > 0) lines.push("", ...footer);
  return lines.join("\n");
}
