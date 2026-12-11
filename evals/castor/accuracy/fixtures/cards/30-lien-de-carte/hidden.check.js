import { test } from "node:test";
import assert from "node:assert/strict";
import { cardUrl } from "../src/links.js";

test("cardUrl", () => {
  assert.equal(cardUrl("https://app.example.org", "b1", 42), "https://app.example.org/boards/b1/cards/42");
  assert.equal(cardUrl("https://app.example.org/", "b 1", "x/y"), "https://app.example.org/boards/b%201/cards/x%2Fy");
});
