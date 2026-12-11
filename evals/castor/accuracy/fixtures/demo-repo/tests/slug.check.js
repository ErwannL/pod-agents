import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";

test("slugify sépare les mots par des tirets", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});
