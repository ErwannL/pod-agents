import { test } from "node:test";
import assert from "node:assert/strict";
import { displayName } from "../src/users.js";

test("displayName", () => {
  assert.equal(displayName({ firstName: "Erwann", lastName: "Laplante" }), "Erwann L.");
  assert.equal(displayName({ firstName: "Erwann" }), "Erwann");
  assert.equal(displayName({ lastName: "Laplante" }), "Laplante");
  assert.equal(displayName({}), "Anonyme");
});
