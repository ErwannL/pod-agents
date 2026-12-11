import { test } from "node:test";
import assert from "node:assert/strict";
import { findCard } from "../src/search.js";

test("findCard ignore la casse et les espaces", () => {
  const cards = [{ title: "Préparer la démo" }, { title: "Écrire le bilan" }];
  assert.equal(findCard(cards, "  BILAN ")?.title, "Écrire le bilan");
  assert.equal(findCard(cards, "absent"), null);
});
