import { test } from "node:test";
import assert from "node:assert/strict";
import { sortByPriority } from "../src/cards.js";

test("priorité inconnue en dernier", () => {
  const cards = [{ id: 1, priority: "???" }, { id: 2, priority: "basse" }, { id: 3, priority: "urgente" }];
  assert.deepEqual(sortByPriority(cards).map((card) => card.id), [3, 2, 1]);
});

test("tri stable", () => {
  const cards = [{ id: 1, priority: "haute" }, { id: 2, priority: "haute" }, { id: 3, priority: "zzz" }, { id: 4, priority: "zzz" }];
  assert.deepEqual(sortByPriority(cards).map((card) => card.id), [1, 2, 3, 4]);
});
