import { test } from "node:test";
import assert from "node:assert/strict";
import { initials } from "../src/users.js";

test("initials : deux lettres au plus", () => {
  assert.equal(initials("Anne Marie Dupont"), "AD");
  assert.equal(initials("Cher"), "C");
  assert.equal(initials("  erwann   laplante "), "EL");
  assert.equal(initials("Erwann Laplante"), "EL");
});
