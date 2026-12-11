import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";

test("slugify sans tiret au début ni à la fin", () => {
  assert.equal(slugify("  Hello, World!  "), "hello-world");
  assert.equal(slugify("!!!Bonjour!!!"), "bonjour");
  assert.equal(slugify("Hello World"), "hello-world");
});
