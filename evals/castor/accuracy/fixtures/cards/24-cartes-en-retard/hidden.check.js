import { test } from "node:test";
import assert from "node:assert/strict";
import { overdueCount } from "../src/stats.js";

test("overdueCount ignore les cartes terminées et sans échéance", () => {
  const now = new Date("2026-03-10T12:00:00Z");
  const cards = [
    { due: "2026-03-01", done: false },
    { due: "2026-03-01", done: true },
    { due: "2026-04-01", done: false },
    { due: null, done: false },
  ];
  assert.equal(overdueCount(cards, now), 1);
});
