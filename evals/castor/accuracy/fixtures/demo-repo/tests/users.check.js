import { test } from "node:test";
import assert from "node:assert/strict";
import { initials } from "../src/users.js";

test("initials", () => {
  assert.equal(initials("Erwann Laplante"), "EL");
});
