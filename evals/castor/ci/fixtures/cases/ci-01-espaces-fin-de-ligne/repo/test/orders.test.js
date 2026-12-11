import { test } from "node:test";
import assert from "node:assert/strict";
import { exportOrdersCsv, listOrders } from "../src/orders.js";

test("listOrders", () => {
  assert.deepEqual(listOrders([{ id: 1, total: 3, note: "x" }]), [{ id: 1, total: 3 }]);
});

test("exportOrdersCsv", () => {
  assert.equal(exportOrdersCsv([{ id: 1, total: 3 }, { id: 2, total: 5 }]), "id,total\n1,3\n2,5");
});
