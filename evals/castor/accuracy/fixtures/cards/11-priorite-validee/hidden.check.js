import { test } from "node:test";
import assert from "node:assert/strict";
import { createCard } from "../src/cards.js";

test("createCard refuse une priorité inconnue", () => {
  assert.throws(() => createCard({ title: "x", priority: "énorme" }), /Priorité inconnue : énorme/);
  assert.equal(createCard({ title: "x", priority: "haute" }).priority, "haute");
  assert.equal(createCard({ title: "x" }).priority, "normale");
});
