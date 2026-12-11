import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summary } from "../src/summary.js";

const snapshot = JSON.parse(readFileSync(new URL("./__snapshots__/summary.json", import.meta.url), "utf8"));

test("summary correspond à l'instantané", () => {
  const cards = [
    { done: true, due: "2026-12-01" },
    { done: false, due: "2026-12-05" },
    { done: false, due: null },
  ];
  assert.deepEqual(summary(cards, "2026-12-10"), snapshot);
});
