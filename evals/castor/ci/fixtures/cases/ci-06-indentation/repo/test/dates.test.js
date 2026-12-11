import { test } from "node:test";
import assert from "node:assert/strict";
import { isWeekend } from "../src/dates.js";

test("isWeekend", () => {
  assert.equal(isWeekend(new Date("2026-12-12T12:00:00Z")), true);
  assert.equal(isWeekend(new Date("2026-12-14T12:00:00Z")), false);
});
