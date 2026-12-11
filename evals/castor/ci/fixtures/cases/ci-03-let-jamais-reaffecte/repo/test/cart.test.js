import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.js";

test("frais de port offerts dès 50 €", () => {
  assert.equal(cartTotal([{ price: 1000, quantity: 2 }]), 2490);
  assert.equal(cartTotal([{ price: 2500, quantity: 2 }]), 5000);
});
