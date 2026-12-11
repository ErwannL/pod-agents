import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWeek } from "../src/dates.js";

test("isoWeek suit la norme ISO 8601", () => {
  assert.equal(isoWeek("2026-01-01"), 1);
  assert.equal(isoWeek("2021-01-01"), 53);
  assert.equal(isoWeek("2026-12-31"), 53);
  assert.equal(isoWeek("2024-12-30"), 1);
  assert.equal(isoWeek("2026-06-15"), 25);
  assert.equal(isoWeek(new Date("2027-01-03T12:00:00Z")), 53);
});
