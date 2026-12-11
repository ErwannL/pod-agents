import { test } from "node:test";
import assert from "node:assert/strict";
import { searchCards } from "../src/search.js";

test("searchCards : tous les mots, dans n'importe quel ordre", () => {
  const cards = [{ title: "Export CSV des commandes" }, { title: "Export PDF" }];
  assert.deepEqual(searchCards(cards, "CSV Export").map((card) => card.title), ["Export CSV des commandes"]);
  assert.deepEqual(searchCards(cards, "Export").length, 2);
});
