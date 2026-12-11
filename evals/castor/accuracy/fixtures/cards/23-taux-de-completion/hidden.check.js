import { test } from "node:test";
import assert from "node:assert/strict";
import { completionRate } from "../src/stats.js";

test("completionRate", () => {
  assert.equal(completionRate([{ done: true }, { done: false }, { done: false }]), 33);
  assert.equal(completionRate([{ done: true }, { done: true }]), 100);
  assert.equal(completionRate([]), 0);
});
