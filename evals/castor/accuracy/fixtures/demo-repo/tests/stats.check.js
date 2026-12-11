import { test } from "node:test";
import assert from "node:assert/strict";
import { countByList } from "../src/stats.js";

test("countByList", () => {
  assert.deepEqual(countByList([{ list: "A" }, { list: "A" }, { list: "B" }]), { A: 2, B: 1 });
});
