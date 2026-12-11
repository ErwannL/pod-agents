import { test } from "node:test";
import assert from "node:assert/strict";
import { formatEuros } from "../src/money.js";

test("montants négatifs entre parenthèses", () => {
  assert.equal(formatEuros(-500), "(5.00 €)");
  assert.equal(formatEuros(500), "5.00 €");
  assert.equal(formatEuros(0), "0.00 €");
});
