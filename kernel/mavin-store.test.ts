import assert from "node:assert/strict";
import test from "node:test";
import { loadMavinStore, quoteMavin } from "./mavin-store.ts";

test("Mavin snapshot has scoped variants and integer prices", () => {
  const store = loadMavinStore();
  assert.equal(store.catalog.length, 200);
  assert.equal(new Set(store.catalog.map((entry) => entry.sku)).size, 200);
  assert.ok(store.catalog.every((entry) => entry.tenant_id === "mavin" && Number.isSafeInteger(entry.price)));
  const entry = store.catalog.find((item) => item.active && (item.stock ?? 0) > 0);
  assert.ok(entry);
  assert.equal(quoteMavin([{ sku: entry.sku, quantity: 1 }], 100000000, "Cairo").status, "within_budget");
});
