import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDuration } from "../src/duration.js";

test("parseDuration lit heures et minutes", () => {
  assert.equal(parseDuration("1h30"), 90 * 60_000);
  assert.equal(parseDuration("2h"), 120 * 60_000);
  assert.equal(parseDuration("45min"), 45 * 60_000);
  assert.equal(parseDuration("1h05min"), 65 * 60_000);
});

test("parseDuration refuse un texte illisible", () => {
  assert.throws(() => parseDuration("abc"), /Durée invalide/);
  assert.throws(() => parseDuration(""), /Durée invalide/);
});
