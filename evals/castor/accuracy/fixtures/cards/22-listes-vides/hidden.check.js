import { test } from "node:test";
import assert from "node:assert/strict";
import { countByList } from "../src/stats.js";

test("countByList inclut les listes vides", () => {
  assert.deepEqual(countByList([{ list: "A" }], ["A", "B"]), { A: 1, B: 0 });
  assert.deepEqual(countByList([{ list: "A" }]), { A: 1 });
});
