import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDuration } from "../src/duration.js";

const minutes = (count) => count * 60_000;

test("formatDuration affiche les heures", () => {
  assert.equal(formatDuration(minutes(65)), "1 h 05 min");
  assert.equal(formatDuration(minutes(120)), "2 h 00 min");
  assert.equal(formatDuration(minutes(45)), "45 min");
  assert.equal(formatDuration(minutes(59) + 29_000), "59 min");
});
