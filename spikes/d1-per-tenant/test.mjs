import assert from "node:assert";
import { Miniflare } from "miniflare";

const code = await import("node:fs").then((fs) =>
  fs.readFileSync(new URL("./worker.mjs", import.meta.url), "utf8")
);
const mf = new Miniflare({
  modules: true,
  script: code,
  compatibilityDate: "2025-01-01",
  d1Databases: ["DB_CENTRAL", "DB_ORG_A"],
});

const central = await mf.getD1Database("DB_CENTRAL");
const orgA = await mf.getD1Database("DB_ORG_A");

// central registry schema + row
await central
  .prepare("CREATE TABLE installations (installation_id TEXT PRIMARY KEY, store_id TEXT, status TEXT)")
  .run();
await central
  .prepare("INSERT INTO installations VALUES ('inst-a','store-a','active')")
  .run();

// org-a company DB schema + rows
await orgA
  .prepare("CREATE TABLE catalog (sku TEXT PRIMARY KEY, name TEXT)")
  .run();
await orgA.prepare("INSERT INTO catalog VALUES ('a1','Shirt'), ('a2','Pants')").run();

const res1 = await mf.dispatchFetch("http://localhost/installations?org=central");
const body1 = await res1.json();
assert.equal(body1.status, "success");
assert.equal(body1.db, "DB_CENTRAL");
assert.deepEqual(body1.rows, [
  { installation_id: "inst-a", store_id: "store-a", status: "active" },
]);
console.log("central registry via binding OK:", JSON.stringify(body1.rows));

const res2 = await mf.dispatchFetch("http://localhost/catalog?org=org-a");
const body2 = await res2.json();
assert.equal(body2.db, "DB_ORG_A");
assert.deepEqual(body2.rows.map((r) => r.sku), ["a1", "a2"]);
console.log("org-a DB via binding OK:", JSON.stringify(body2.rows));

const res3 = await mf.dispatchFetch("http://localhost/catalog?org=org-b");
const body3 = await res3.json();
assert.equal(res3.status, 404);
assert.equal(body3.code, "NO_DB_BINDING");
console.log("unbound tenant fail-closed OK:", JSON.stringify(body3));

await mf.dispose();
console.log("SPIKE PASSED: per-company D1 bindings route + isolate + fail closed");
