import { test } from "node:test";
import assert from "node:assert/strict";
import { sumCents } from "../src/money.js";

test("sumCents additionne les centimes", () => {
  assert.equal(sumCents([{ cents: 100 }, { cents: 250 }]), 350);
  assert.equal(sumCents([]), 0);
});

test("sumCents refuse un montant invalide", () => {
  assert.throws(() => sumCents([{ cents: 1.5 }]), /Montant invalide/);
  assert.throws(() => sumCents([{ cents: "3" }]), /Montant invalide/);
});
