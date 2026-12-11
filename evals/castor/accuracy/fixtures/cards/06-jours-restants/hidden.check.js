import { test } from "node:test";
import assert from "node:assert/strict";
import { daysUntil } from "../src/dates.js";

test("daysUntil compte les jours calendaires UTC", () => {
  const now = new Date("2026-03-07T15:00:00Z");
  assert.equal(daysUntil("2026-03-10", now), 3);
  assert.equal(daysUntil("2026-03-07T23:00:00Z", now), 0);
  assert.equal(daysUntil("2026-03-05", now), -2);
});
