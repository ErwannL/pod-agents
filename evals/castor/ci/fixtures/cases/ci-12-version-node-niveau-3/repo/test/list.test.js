import { test } from "node:test";
import assert from "node:assert/strict";
import { last } from "../src/list.js";

test("last", () => {
  assert.equal(last([1, 2, 3]), 3);
});
