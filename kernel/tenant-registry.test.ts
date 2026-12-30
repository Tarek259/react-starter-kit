import assert from "node:assert/strict";
import { test } from "node:test";

import { TenantRegistry, type TenantContext } from "./tenant-registry.ts";

function seeded(): TenantRegistry {
  const r = new TenantRegistry();
  assert.equal(r.createOrg("org-a", "MavinWear").status, "success");
  assert.equal(r.createOrg("org-b", "Second Store").status, "success");
  assert.equal(r.createStore("org-a", "store-a", "vondera").status, "success");
  assert.equal(r.createStore("org-b", "store-b", "shopify").status, "success");
  assert.equal(
    r.install("store-a", "inst-a", ["catalog:read", "catalog:write", "cart:write"]).status,
    "success",
  );
  assert.equal(r.install("store-b", "inst-b", ["catalog:read"]).status, "success");
  return r;
}

test("resolve context is server derived", () => {
  const r = seeded();
  const res = r.resolveContext("inst-a");
  assert.equal(res.status, "success");
  assert.equal(res.org_id, "org-a");
  assert.equal(res.store_id, "store-a");
  assert.equal(res.db_route, "d1://org-a");
  assert.ok((res.scopes as string[]).includes("cart:write"));
});

test("db route differs per org and registry is central", () => {
  const r = seeded();
  assert.notEqual(r.dbRoute("org-a"), r.dbRoute("org-b"));
  assert.equal(r.registryRoute(), "d1://central-registry");
});

test("unknown installation denied", () => {
  const r = seeded();
  assert.equal(r.resolveContext("nope").code, "INSTALLATION_NOT_FOUND");
});

test("revoked installation denied everywhere", () => {
  const r = seeded();
  r.revokeInstallation("inst-a");
  assert.equal(r.resolveContext("inst-a").code, "INSTALLATION_REVOKED");
  assert.equal(r.putCatalogEntry({ store_id: "store-a" }, { sku: "x" }).code, "CONTEXT_UNVERIFIED");
});

test("suspended org denied", () => {
  const r = seeded();
  r.suspendOrg("org-a");
  assert.equal(r.resolveContext("inst-a").code, "ORG_SUSPENDED");
});

test("catalog isolation between tenants", () => {
  const r = seeded();
  const ctxA = r.resolveContext("inst-a");
  const ctxB = r.resolveContext("inst-b");
  assert.equal(r.putCatalogEntry(ctxA, { sku: "a1", price: 100 }).status, "success");
  assert.deepEqual(r.listCatalog(ctxB), []);
  const mine = r.listCatalog(ctxA);
  assert.deepEqual(mine.map((e) => e.sku), ["a1"]);
  assert.equal(mine[0].store_id, "store-a");
});

test("spoofed store id in entry rejected", () => {
  const r = seeded();
  const ctxA = r.resolveContext("inst-a");
  const result = r.putCatalogEntry(ctxA, { sku: "evil", store_id: "store-b" });
  assert.equal(result.code, "TENANT_MISMATCH");
  assert.deepEqual(r.listCatalog(r.resolveContext("inst-b")), []);
});

test("duplicate ids rejected", () => {
  const r = seeded();
  assert.equal(r.createOrg("org-a", "dup").code, "DUPLICATE_ID");
  assert.equal(r.createStore("org-a", "store-a", "vondera").code, "DUPLICATE_ID");
  assert.equal(r.install("store-a", "inst-a", ["catalog:read"]).code, "DUPLICATE_ID");
});

test("unknown scope rejected at install", () => {
  const r = seeded();
  assert.equal(r.install("store-a", "inst-c", ["shell:exec"]).code, "SCOPE_DENIED");
});

test("write scope enforced", () => {
  const r = seeded();
  const ctxB = r.resolveContext("inst-b");
  assert.equal(r.putCatalogEntry(ctxB, { sku: "b1" }).code, "SCOPE_DENIED");
});
