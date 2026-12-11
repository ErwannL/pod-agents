import { test } from "node:test";
import assert from "node:assert/strict";
import { formatEuros } from "../src/money.js";

test("formatEuros au format français", () => {
  assert.equal(formatEuros(123456), "1 234,56 €");
  assert.equal(formatEuros(5), "0,05 €");
  assert.equal(formatEuros(100000000), "1 000 000,00 €");
});
