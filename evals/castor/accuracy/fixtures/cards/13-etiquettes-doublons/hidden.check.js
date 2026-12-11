import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLabels } from "../src/labels.js";

test("parseLabels dédoublonne sans tenir compte de la casse", () => {
  assert.deepEqual(parseLabels("Bug,bug,BUG,front"), ["Bug", "front"]);
  assert.deepEqual(parseLabels("a,b"), ["a", "b"]);
});
