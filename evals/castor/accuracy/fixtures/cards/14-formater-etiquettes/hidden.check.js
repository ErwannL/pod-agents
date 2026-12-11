import { test } from "node:test";
import assert from "node:assert/strict";
import { formatLabels } from "../src/labels.js";

test("formatLabels trie et joint", () => {
  assert.equal(formatLabels(["front", "Bug", "api"]), "api, Bug, front");
  assert.equal(formatLabels([]), "");
});
