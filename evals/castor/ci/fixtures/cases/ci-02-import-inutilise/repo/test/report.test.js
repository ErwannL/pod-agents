import { test } from "node:test";
import assert from "node:assert/strict";
import { reportLine } from "../src/report.js";

test("reportLine", () => {
  assert.equal(reportLine({ id: 7, total: 1250 }), "Commande 7 : 12.50 €");
});
