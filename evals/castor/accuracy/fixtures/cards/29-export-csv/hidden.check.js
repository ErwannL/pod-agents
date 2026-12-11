import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv } from "../src/index.js";

test("toCsv", () => {
  const csv = toCsv([
    { id: 1, title: "Simple", list: "À faire", due: "2026-03-01" },
    { id: 2, title: 'Dit "bonjour", puis part', list: "Fait", due: null },
  ]);
  assert.equal(csv, 'id,title,list,due\n1,Simple,À faire,2026-03-01\n2,"Dit ""bonjour"", puis part",Fait,');
  assert.equal(toCsv([]), "id,title,list,due");
});
