import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";

test("slugify coupe à 60 caractères par défaut", () => {
  assert.equal(slugify("a".repeat(100)).length, 60);
});

test("slugify accepte maxLength et ne finit pas par un tiret", () => {
  assert.equal(slugify("hello world again", { maxLength: 6 }), "hello");
  assert.equal(slugify("hello world again", { maxLength: 11 }), "hello-world");
  assert.equal(slugify("Hello World"), "hello-world");
});
