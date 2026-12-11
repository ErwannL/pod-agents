import { test } from "node:test";
import assert from "node:assert/strict";
import { isOverdue } from "../src/dates.js";

test("une carte terminée n'est jamais en retard", () => {
  const now = new Date("2026-03-10T12:00:00Z");
  assert.equal(isOverdue({ due: "2026-03-01", done: true }, now), false);
  assert.equal(isOverdue({ due: "2026-03-01", done: false }, now), true);
  assert.equal(isOverdue({ due: "2026-03-01" }, now), true);
});
