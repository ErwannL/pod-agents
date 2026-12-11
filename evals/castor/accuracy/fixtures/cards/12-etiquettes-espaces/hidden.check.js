import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLabels } from "../src/labels.js";

test("parseLabels nettoie les espaces et ignore les vides", () => {
  assert.deepEqual(parseLabels(" bug, ,front ,  "), ["bug", "front"]);
  assert.deepEqual(parseLabels(""), []);
  assert.deepEqual(parseLabels("a,b"), ["a", "b"]);
});
