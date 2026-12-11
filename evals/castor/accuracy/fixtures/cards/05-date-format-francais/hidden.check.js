import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDate } from "../src/dates.js";

test("formatDate au format JJ/MM/AAAA", () => {
  assert.equal(formatDate("2026-03-07T12:00:00Z"), "07/03/2026");
  assert.equal(formatDate(new Date(Date.UTC(2026, 11, 25))), "25/12/2026");
});
