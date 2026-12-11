import { test } from "node:test";
import assert from "node:assert/strict";
import { searchCards } from "../src/search.js";

test("searchCards", () => {
  assert.deepEqual(searchCards([{ title: "Export CSV" }, { title: "Autre" }], "Export"), [{ title: "Export CSV" }]);
});
