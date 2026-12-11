import { test } from "node:test";
import assert from "node:assert/strict";
import { isOverdue, parseDate } from "../src/dates.js";

test("parseDate refuse une date invalide", () => {
  assert.throws(() => parseDate("pas une date"), /Date invalide/);
});

test("isOverdue", () => {
  assert.equal(isOverdue({ due: null }), false);
  assert.equal(isOverdue({ due: "2000-01-01" }, new Date("2026-01-01")), true);
});
