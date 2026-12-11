import { test } from "node:test";
import assert from "node:assert/strict";
import { validateTitle } from "../src/validate.js";

test("validateTitle", () => {
  assert.deepEqual(validateTitle(""), ["Le titre est obligatoire."]);
  assert.deepEqual(validateTitle("Titre"), []);
});
