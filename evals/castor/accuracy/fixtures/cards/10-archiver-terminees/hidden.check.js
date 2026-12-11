import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveDone } from "../src/cards.js";

test("archiveDone sépare sans modifier l'entrée", () => {
  const cards = [{ id: 1, done: true }, { id: 2, done: false }, { id: 3, done: true }];
  const copy = structuredClone(cards);
  const { active, archived } = archiveDone(cards);
  assert.deepEqual(active.map((card) => card.id), [2]);
  assert.deepEqual(archived.map((card) => card.id), [1, 3]);
  assert.deepEqual(cards, copy);
});
