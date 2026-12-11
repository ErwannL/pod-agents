import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeLabel } from "../src/labels.js";

test("normalizeLabel", () => {
  assert.equal(normalizeLabel("  Très   Urgent "), "très-urgent");
});
