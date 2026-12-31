import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

const directory = new URL("./", import.meta.url);
const sql = async (name) => readFile(new URL(name, directory), "utf8");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("worker.ts", directory))],
  bundle: true, write: false, format: "esm", platform: "browser",
});
const runtime = new Miniflare({
  modules: true, script: bundle.outputFiles[0].text,
  compatibilityDate: "2025-01-01", d1Databases: ["REGISTRY", "TENANT_A", "TENANT_B"],
  r2Buckets: ["KNOWLEDGE_BUCKET"],
  queueProducers: { KNOWLEDGE_QUEUE: "knowledge" },
  queueConsumers: { knowledge: { maxBatchTimeout: 0 } },
});
const hash = (token) => createHash("sha256").update(token).digest("hex");
try {
  const home = await runtime.dispatchFetch("http://local/");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /AI Sales Worker/);
  const health = await runtime.dispatchFetch("http://local/health");
  assert.deepEqual(await health.json(), { status: "ok", service: "ai-sales-worker" });
  const registry = await runtime.getD1Database("REGISTRY");
  const a = await runtime.getD1Database("TENANT_A");
  const b = await runtime.getD1Database("TENANT_B");
  await registry.exec((await sql("registry.sql")).replace(/\n/g, " "));
  await a.exec((await sql("tenant.sql")).replace(/\n/g, " "));
  await b.exec((await sql("tenant.sql")).replace(/\n/g, " "));
  await registry.prepare("INSERT INTO organizations VALUES ('a','TENANT_A','active'),('b','TENANT_B','active')").run();
  await registry.prepare("INSERT INTO stores VALUES ('sa','a','active'),('sb','b','active')").run();
  const tokenA = "a".repeat(32);
  const tokenB = "b".repeat(32);
  for (const [token, store] of [[tokenA, "sa"], [tokenB, "sb"]]) {
    await registry.prepare("INSERT INTO sessions VALUES (?, ?, ?, 0, 'catalog:read')")
      .bind(hash(token), store, Math.floor(Date.now() / 1000) + 300).run();
  }
  await a.prepare("INSERT INTO catalog VALUES ('sa','shirt-a',10000,5,1)").run();
  await b.prepare("INSERT INTO catalog VALUES ('sb','shirt-b',20000,5,1)").run();
  const get = (token, path = "/v1/catalog") => runtime.dispatchFetch("http://local" + path, {
    headers: token ? { Authorization: "Bearer " + token } : {},
  });
  assert.equal((await get()).status, 401);
  const catalogA = await (await get(tokenA, "/v1/catalog?org=b")).json();
  assert.deepEqual(catalogA.catalog.map((row) => row.sku), ["shirt-a"]);
  const catalogB = await (await get(tokenB)).json();
  assert.deepEqual(catalogB.catalog.map((row) => row.sku), ["shirt-b"]);
  const quote = (sku) => runtime.dispatchFetch("http://local/v1/quotes", {
    method: "POST", headers: { Authorization: "Bearer " + tokenA, "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ sku, quantity: 1 }], budget: 15000, shipping: 500 }),
  });
  assert.equal((await (await quote("shirt-a")).json()).quote.total, 10500);
  assert.equal((await quote("shirt-b")).status, 400);
  const writer = "w".repeat(32);
  const reader = "r".repeat(32);
  for (const [token, scope] of [[writer, "knowledge:write"], [reader, "knowledge:read"]]) {
    await registry.prepare("INSERT INTO sessions VALUES (?, 'sa', ?, 0, ?)")
      .bind(hash(token), Math.floor(Date.now() / 1000) + 300, scope).run();
  }
  const post = (path, token, body) => runtime.dispatchFetch("http://local" + path, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "text/plain" }, body,
  });
  const uploaded = await post("/v1/knowledge", writer, "Cotton shirts can be returned within 14 days.");
  assert.equal(uploaded.status, 202);
  assert.equal((await post("/v1/knowledge", reader, "forbidden")).status, 403);
  let found = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await post("/v1/knowledge/search", reader, "Cotton");
    const body = await response.json();
    if (body.results?.length) { found = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(found, true, "queue must index the R2 document");
  const documentId = (await uploaded.json()).document_id;
  assert.equal((await post("/v1/knowledge/delete", writer, documentId)).status, 200);
  assert.deepEqual((await (await post("/v1/knowledge/search", reader, "Cotton")).json()).results, []);
  assert.equal((await post("/v1/knowledge/search", tokenB, "Cotton")).status, 403);
  const readerB = "z".repeat(32);
  await registry.prepare("INSERT INTO sessions VALUES (?, 'sb', ?, 0, 'knowledge:read')")
    .bind(hash(readerB), Math.floor(Date.now() / 1000) + 300).run();
  assert.deepEqual((await (await post("/v1/knowledge/search", readerB, "Cotton")).json()).results, []);
  const moduleBundle = await build({
    entryPoints: [fileURLToPath(new URL("knowledge.ts", directory))],
    bundle: true, write: false, format: "esm", platform: "browser",
  });
  const knowledge = await import("data:text/javascript;base64," + Buffer.from(moduleBundle.outputFiles[0].text).toString("base64"));
  const bucket = await runtime.getR2Bucket("KNOWLEDGE_BUCKET");
  const id = randomUUID();
  const key = "test/" + id;
  await bucket.put(key, "معلومات عن سياسة استرجاع الملابس خلال أربعة عشر يومًا");
  await a.prepare("INSERT INTO knowledge_documents VALUES (?, 'sa', ?, 'pending')").bind(id, key).run();
  const vectors = new Map();
  let release;
  let entered;
  const waiting = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const env = {
    REGISTRY: registry, TENANT_A: a, KNOWLEDGE_BUCKET: bucket,
    KNOWLEDGE_QUEUE: { send: async () => {} },
    AI: { run: async (_model, input) => ({ data: input.text.map(() => [1, 0]) }) },
    VECTORS: {
      upsert: async (rows) => { entered(); await gate; for (const row of rows) vectors.set(row.id, row); },
      deleteByIds: async (ids) => { for (const vectorId of ids) vectors.delete(vectorId); },
    },
  };
  const job = { org_id: "a", store_id: "sa", document_id: id };
  const indexing = knowledge.indexKnowledge(env, job);
  await waiting;
  const deleted = await knowledge.manageKnowledge(
    new Request("http://local", { method: "POST", body: id }), env, a, job, "delete",
  );
  assert.equal(deleted.status, 200);
  release();
  await indexing;
  assert.equal(vectors.size, 0, "late vector upsert must be cleaned up");
  assert.equal((await a.prepare("SELECT count(*) AS n FROM knowledge_chunks WHERE document_id=?").bind(id).first()).n, 0);
  const oversized = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(32769)); controller.close(); },
  });
  const tooLarge = await knowledge.uploadKnowledge(new Request("http://local", {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: oversized, duplex: "half",
  }), env, job, a);
  assert.equal(tooLarge.status, 413);
  const longQuery = "سياسة استرجاع الملابس ".repeat(10);
  assert.deepEqual(await knowledge.searchKnowledge({}, a, "sa", longQuery), []);
  await registry.prepare("UPDATE sessions SET revoked=1 WHERE token_hash=?").bind(hash(tokenA)).run();
  assert.equal((await get(tokenA)).status, 401);
  console.log("D1 Worker integration: authentication, tenant isolation, quotes and revocation passed");
} finally {
  await runtime.dispose();
}
