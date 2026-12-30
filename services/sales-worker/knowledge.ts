import { readBody } from "./body.ts";
export interface Statement {
  bind(...values: (string | number)[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown>;
}
interface Bucket {
  put(key: string, value: string): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  delete(key: string): Promise<void>;
}
interface Queue {
  send(message: KnowledgeJob): Promise<void>;
}
interface AI {
  run(model: string, input: { text: string[] }): Promise<{ data: number[][] }>;
}
interface Vectors {
  deleteByIds(ids: string[]): Promise<unknown>;
  upsert(vectors: { id: string; values: number[]; namespace: string }[]): Promise<unknown>;
  query(values: number[], options: { namespace: string; topK: number }): Promise<{ matches: { id: string }[] }>;
}
export interface KnowledgeEnv {
  REGISTRY: Database;
  TENANT_A?: Database;
  TENANT_B?: Database;
  KNOWLEDGE_BUCKET?: Bucket;
  KNOWLEDGE_QUEUE?: Queue;
  AI?: AI;
  VECTORS?: Vectors;
}
interface Context {
  org_id: string;
  store_id: string;
}
export interface KnowledgeJob extends Context {
  document_id: string;
}
interface Document {
  id: string;
  object_key: string;
  status: string;
}

export function tenantDatabase(env: KnowledgeEnv, binding: string): Database | undefined {
  return binding === "TENANT_A" ? env.TENANT_A : binding === "TENANT_B" ? env.TENANT_B : undefined;
}

export async function uploadKnowledge(request: Request, env: KnowledgeEnv, context: Context, db: Database) {
  if (!env.KNOWLEDGE_BUCKET || !env.KNOWLEDGE_QUEUE) return Response.json({ code: "KNOWLEDGE_UNAVAILABLE" }, { status: 503 });
  if (!request.headers.get("Content-Type")?.startsWith("text/plain")) {
    return Response.json({ code: "TEXT_REQUIRED" }, { status: 415 });
  }
  const text = await readBody(request, 32768);
  if (text === null) return Response.json({ code: "PAYLOAD_TOO_LARGE_OR_INVALID" }, { status: 413 });
  if (!text.trim()) {
    return Response.json({ code: "INVALID_DOCUMENT" }, { status: 400 });
  }
  const id = crypto.randomUUID();
  const key = [context.org_id, context.store_id, id].map(encodeURIComponent).join("/");
  await env.KNOWLEDGE_BUCKET.put(key, text);
  await db.prepare("INSERT INTO knowledge_documents (id,store_id,object_key,status) VALUES (?,?,?,'pending')")
    .bind(id, context.store_id, key).run();
  // A failed send leaves a pending document available for a retry.
  try {
    await env.KNOWLEDGE_QUEUE.send({ org_id: context.org_id, store_id: context.store_id, document_id: id });
  } catch {
    return Response.json({ code: "QUEUE_UNAVAILABLE", document_id: id }, { status: 503 });
  }
  return Response.json({ document_id: id, status: "pending" }, { status: 202 });
}

export async function indexKnowledge(env: KnowledgeEnv, job: KnowledgeJob) {
  const route = await env.REGISTRY.prepare(
    "SELECT o.db_binding FROM stores s JOIN organizations o ON s.org_id=o.id " +
    "WHERE s.id=? AND o.id=? AND s.status='active' AND o.status='active'",
  ).bind(job.store_id, job.org_id).first<{ db_binding: string }>();
  const db = route && tenantDatabase(env, route.db_binding);
  if (!db || !env.KNOWLEDGE_BUCKET) throw new Error("Knowledge route unavailable");
  const doc = await db.prepare("SELECT id,object_key,status FROM knowledge_documents WHERE id=? AND store_id=?")
    .bind(job.document_id, job.store_id).first<Document>();
  if (!doc) throw new Error("Document not found");
  if (doc.status !== "pending") {
    if (doc.status === "deleted") await removeVectors(env, doc.id);
    return;
  }
  const object = await env.KNOWLEDGE_BUCKET.get(doc.object_key);
  if (!object) throw new Error("Source object missing");
  const text = await object.text();
  const chunks = text.match(/[\s\S]{1,800}/gu) ?? [];
  const rows = chunks.map((content, index) => ({
    id: doc.id + ":" + index, content,
  }));
  if (env.AI && env.VECTORS) {
    const embedding = await env.AI.run("@cf/baai/bge-m3", { text: rows.map((row) => row.content) });
    if (embedding.data.length !== rows.length) throw new Error("Invalid embedding response");
    await env.VECTORS.upsert(rows.map((row, index) => ({
      id: row.id, values: embedding.data[index], namespace: job.store_id,
    })));
  }
  await db.batch([
    db.prepare("DELETE FROM knowledge_chunks WHERE document_id=? AND store_id=? " +
      "AND EXISTS (SELECT 1 FROM knowledge_documents WHERE id=? AND store_id=? AND status='pending')")
      .bind(doc.id, job.store_id, doc.id, job.store_id),
    ...rows.map((row) => db.prepare(
      "INSERT INTO knowledge_chunks (id,document_id,store_id,content) " +
      "SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM knowledge_documents WHERE id=? AND store_id=? AND status='pending')",
    ).bind(row.id, doc.id, job.store_id, row.content, doc.id, job.store_id)),
    db.prepare("UPDATE knowledge_documents SET status='indexed' WHERE id=? AND store_id=? AND status='pending'")
      .bind(doc.id, job.store_id),
  ]);
  const current = await db.prepare("SELECT status FROM knowledge_documents WHERE id=? AND store_id=?")
    .bind(doc.id, job.store_id).first<{ status: string }>();
  if (current?.status === "deleted") await removeVectors(env, doc.id);
}

// A source is capped at 32768 bytes and each chunk contains up to 800
// Unicode code points, so at most 41 deterministic IDs can exist.
async function removeVectors(env: KnowledgeEnv, documentId: string) {
  if (!env.VECTORS) return;
  await env.VECTORS.deleteByIds(Array.from({ length: 41 }, (_, index) => documentId + ":" + index));
}

export async function searchKnowledge(env: KnowledgeEnv, db: Database, storeId: string, query: string) {
  if (env.AI && env.VECTORS) {
    const embedding = await env.AI.run("@cf/baai/bge-m3", { text: [query] });
    if (!embedding.data[0]) throw new Error("Invalid embedding response");
    const matches = await env.VECTORS.query(embedding.data[0], { namespace: storeId, topK: 5 });
    const rows: { id: string; document_id: string; content: string }[] = [];
    for (const match of matches.matches) {
      const row = await db.prepare("SELECT c.id,c.document_id,c.content FROM knowledge_chunks c " +
        "JOIN knowledge_documents d ON d.id=c.document_id AND d.store_id=c.store_id " +
        "WHERE c.id=? AND c.store_id=? AND d.status='indexed'")
        .bind(match.id, storeId).first<{ id: string; document_id: string; content: string }>();
      if (row) rows.push(row);
    }
    return rows;
  }
  const { results } = await db.prepare("SELECT c.id,c.document_id,c.content FROM knowledge_chunks c " +
    "JOIN knowledge_documents d ON d.id=c.document_id AND d.store_id=c.store_id " +
    "WHERE c.store_id=? AND d.status='indexed' AND instr(c.content, ?) > 0 LIMIT 5")
    .bind(storeId, query).all<{ id: string; document_id: string; content: string }>();
  return results;
}

export async function manageKnowledge(
  request: Request, env: KnowledgeEnv, db: Database, context: Context, action: "retry" | "delete",
) {
  const id = (await readBody(request, 64))?.trim() ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return Response.json({ code: "INVALID_ID" }, { status: 400 });
  const doc = await db.prepare("SELECT id,object_key,status FROM knowledge_documents WHERE id=? AND store_id=?")
    .bind(id, context.store_id).first<Document>();
  if (!doc) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
  if (action === "retry") {
    if (doc.status !== "pending") return Response.json({ code: "INVALID_STATUS" }, { status: 409 });
    if (!env.KNOWLEDGE_QUEUE) return Response.json({ code: "QUEUE_UNAVAILABLE" }, { status: 503 });
    await env.KNOWLEDGE_QUEUE.send({ org_id: context.org_id, store_id: context.store_id, document_id: id });
    return Response.json({ status: "pending" }, { status: 202 });
  }
  if (!env.KNOWLEDGE_BUCKET) return Response.json({ code: "BUCKET_UNAVAILABLE" }, { status: 503 });
  // Tombstone first: searches always join against the current document status.
  await db.batch([
    db.prepare("UPDATE knowledge_documents SET status='deleted' WHERE id=? AND store_id=?").bind(id, context.store_id),
    db.prepare("DELETE FROM knowledge_chunks WHERE document_id=? AND store_id=?").bind(id, context.store_id),
  ]);
  await removeVectors(env, doc.id);
  await env.KNOWLEDGE_BUCKET.delete(doc.object_key);
  return Response.json({ status: "deleted" });
}
