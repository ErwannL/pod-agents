import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";

test("slugify retire les accents", () => {
  assert.equal(slugify("Été à Paris"), "ete-a-paris");
  assert.equal(slugify("Crème brûlée"), "creme-brulee");
  assert.equal(slugify("Hello World"), "hello-world");
});
