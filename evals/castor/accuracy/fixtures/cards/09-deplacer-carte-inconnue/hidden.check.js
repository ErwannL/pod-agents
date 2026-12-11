import { test } from "node:test";
import assert from "node:assert/strict";
import { moveCard } from "../src/cards.js";

test("moveCard refuse une carte inconnue", () => {
  assert.throws(() => moveCard([{ id: 1, list: "A" }], 2, "B"), /Carte introuvable : 2/);
  assert.deepEqual(moveCard([{ id: 1, list: "A" }], 1, "B"), [{ id: 1, list: "B" }]);
});
