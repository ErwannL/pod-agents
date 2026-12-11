import { test } from "node:test";
import assert from "node:assert/strict";
import { invoiceLine } from "../src/invoice.js";

test("invoiceLine", () => {
  assert.equal(invoiceLine({ label: "Stylo", price: 150, quantity: 3 }), "Stylo : 4.50 €");
});
