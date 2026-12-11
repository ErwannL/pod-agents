import { test } from "node:test";
import assert from "node:assert/strict";
import { validateTitle } from "../src/validate.js";

test("validateTitle limite à 120 caractères", () => {
  assert.deepEqual(validateTitle("a".repeat(121)), ["Le titre dépasse 120 caractères."]);
  assert.deepEqual(validateTitle("a".repeat(120)), []);
  assert.deepEqual(validateTitle(""), ["Le titre est obligatoire."]);
});
