import { test } from "node:test";
import assert from "node:assert/strict";
import { cardUrl, slugify } from "../src/index.js";

test("cardUrl", () => {
  assert.equal(cardUrl({ id: 12, title: "Été à Paris" }), "/cartes/12-ete-a-paris");
  assert.equal(slugify("A b"), "a-b");
});
