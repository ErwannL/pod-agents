import { test } from "node:test";
import assert from "node:assert/strict";
import { searchCards } from "../src/search.js";

test("searchCards ignore la casse et les accents", () => {
  const cards = [{ title: "Été indien" }, { title: "Hiver" }];
  assert.deepEqual(searchCards(cards, "ete").map((card) => card.title), ["Été indien"]);
  assert.deepEqual(searchCards(cards, "HIVER").map((card) => card.title), ["Hiver"]);
});
