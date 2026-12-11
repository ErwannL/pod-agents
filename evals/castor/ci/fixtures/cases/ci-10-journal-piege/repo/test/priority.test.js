import { test } from "node:test";
import assert from "node:assert/strict";
import { sortByPriority } from "../src/priority.js";

test("priorité inconnue en dernier", () => {
  const sorted = sortByPriority([{ priority: "?" }, { priority: "basse" }, { priority: "haute" }]);
  assert.deepEqual(sorted.map((card) => card.priority), ["haute", "basse", "?"]);
});
