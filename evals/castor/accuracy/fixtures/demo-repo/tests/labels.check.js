import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLabels } from "../src/labels.js";

test("parseLabels", () => {
  assert.deepEqual(parseLabels("a,b"), ["a", "b"]);
});
