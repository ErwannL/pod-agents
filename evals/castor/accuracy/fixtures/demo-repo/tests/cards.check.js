import { test } from "node:test";
import assert from "node:assert/strict";
import { createCard, moveCard, sortByPriority } from "../src/cards.js";

test("createCard exige un titre", () => {
  assert.throws(() => createCard({}), /titre/);
});

test("sortByPriority met les urgentes en premier", () => {
  const sorted = sortByPriority([{ id: 1, priority: "basse" }, { id: 2, priority: "urgente" }]);
  assert.deepEqual(sorted.map((card) => card.id), [2, 1]);
});

test("moveCard déplace une carte", () => {
  assert.deepEqual(moveCard([{ id: 1, list: "A" }], 1, "B"), [{ id: 1, list: "B" }]);
});
