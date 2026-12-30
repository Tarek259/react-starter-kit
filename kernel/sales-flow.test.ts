import assert from "node:assert/strict";
import test from "node:test";
import { newDeal, recordConsent } from "./deal-state.ts";
import { loadMavinStore } from "./mavin-store.ts";
import { executeWithReverify, propose } from "./sales-flow.ts";

test("price change invalidates consent before execution", async () => {
  const store = loadMavinStore();
  const entry = store.catalog.find((item) => item.active && (item.stock ?? 0) > 0);
  assert.ok(entry && entry.price !== null);
  const state = newDeal("mavin", "session");
  const request = { state, store, tenantId: "mavin", items: [{ sku: entry.sku, quantity: 1 }],
    budget: 100000000, city: "Cairo", now: 100 };
  const proposal = await propose({ ...request, ttlSeconds: 300 });
  assert.equal(proposal.status, "success");
  assert.ok("fingerprint" in proposal && proposal.fingerprint);
  const fingerprint = proposal.fingerprint;
  recordConsent(state, "mavin", { quoteVersion: state.quote_version, fingerprint, now: 110 });
  entry.price += 500;
  const result = await executeWithReverify({ ...request, now: 120, actionKey: "a",
    quoteVersion: 1, fingerprint, executor: () => { throw new Error("must not execute"); } });
  assert.equal(result.code, "STALE_QUOTE");
  assert.equal(state.consent, null);
});

test("foreign store and unknown shipping are blocked", async () => {
  const store = loadMavinStore();
  const request = { state: newDeal("mavin", "s"), store, tenantId: "other", items: [],
    budget: 1000, city: "Cairo", now: 100, ttlSeconds: 300 };
  assert.equal((await propose(request)).code, "TENANT_MISMATCH");
  const entry = store.catalog.find((item) => item.active && (item.stock ?? 0) > 0);
  assert.ok(entry);
  assert.equal((await propose({ ...request, tenantId: "mavin", city: "Nowhere",
    items: [{ sku: entry.sku, quantity: 1 }] })).code, "MISSING_SHIPPING");
});

test("confirmed quote executes once and replay does not repeat the action", async () => {
  const store = loadMavinStore();
  const entry = store.catalog.find((item) => item.active && (item.stock ?? 0) > 0);
  assert.ok(entry);
  const state = newDeal("mavin", "happy");
  const request = { state, store, tenantId: "mavin", items: [{ sku: entry.sku, quantity: 1 }],
    budget: 100000000, city: "Cairo", now: 100 };
  const proposal = await propose({ ...request, ttlSeconds: 300 });
  assert.ok("fingerprint" in proposal && proposal.fingerprint);
  const fingerprint = proposal.fingerprint;
  assert.equal(recordConsent(state, "mavin", { quoteVersion: state.quote_version, fingerprint, now: 110 }).status, "success");
  let calls = 0;
  const action = { ...request, now: 120, actionKey: "cart-1", quoteVersion: state.quote_version,
    fingerprint, executor: () => ({ cart_id: "local", calls: ++calls }) };
  assert.equal((await executeWithReverify(action)).status, "success");
  assert.equal((await executeWithReverify(action)).status, "success");
  assert.equal(calls, 1);
});
