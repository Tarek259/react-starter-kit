import { readBody } from "./body.ts";
import { indexKnowledge, manageKnowledge, searchKnowledge, tenantDatabase, uploadKnowledge } from "./knowledge.ts";
import type { KnowledgeEnv, KnowledgeJob } from "./knowledge.ts";
import { quoteBasket } from "../../kernel/basket.ts";

type Environment = KnowledgeEnv;
interface Session {
  org_id: string;
  store_id: string;
  db_binding: string;
  scope: string;
}
interface Row {
  sku: string;
  price: number | null;
  stock: number | null;
  active: number;
}

function reply(code: string, status: number) {
  return Response.json({ status: "error", code }, { status });
}

async function hashToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export default {
  async queue(batch: { messages: { body: KnowledgeJob; ack(): void }[] }, env: Environment) {
    for (const message of batch.messages) {
      await indexKnowledge(env, message.body);
      message.ack();
    }
  },
  async fetch(request: Request, env: Environment): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health") {
      return Response.json({ status: "ok", service: "ai-sales-worker" });
    }
    if (request.method === "GET" && path === "/") {
      return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI Sales Worker</title></head>
<body><main><h1>AI Sales Worker</h1><p>Staging API is running.</p>
<p><a href="/health">Health endpoint</a></p>
<h2>API routes</h2><ul>
<li>GET /v1/catalog</li><li>POST /v1/quotes</li>
<li>POST /v1/knowledge</li><li>POST /v1/knowledge/search</li>
</ul><p>API routes require an authorized bearer session.</p></main></body></html>`, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    if (!((path === "/v1/catalog" && request.method === "GET") ||
      (path === "/v1/quotes" && request.method === "POST") ||
      (["/v1/knowledge", "/v1/knowledge/search", "/v1/knowledge/retry", "/v1/knowledge/delete"].includes(path) && request.method === "POST"))) return reply("NOT_FOUND", 404);
    const authorization = request.headers.get("Authorization");
    const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
    if (!token) return reply("UNAUTHENTICATED", 401);
    const session = await env.REGISTRY.prepare(
      "SELECT o.id AS org_id, s.id AS store_id, o.db_binding, t.scope FROM sessions t " +
      "JOIN stores s ON s.id=t.store_id JOIN organizations o ON o.id=s.org_id " +
      "WHERE t.token_hash=? AND t.revoked=0 AND t.expires_at>? AND s.status='active' AND o.status='active'",
    ).bind(await hashToken(token), Math.floor(Date.now() / 1000)).first<Session>();
    if (!session) return reply("UNAUTHENTICATED", 401);
    const requiredScope = path.startsWith("/v1/knowledge") && path !== "/v1/knowledge/search" ? "knowledge:write" :
      path === "/v1/knowledge/search" ? "knowledge:read" : "catalog:read";
    if (session.scope !== requiredScope) return reply("SCOPE_DENIED", 403);
    // Only configured bindings can be selected. The client never chooses a database.
    const db = tenantDatabase(env, session.db_binding);
    if (!db) return reply("TENANT_DATABASE_UNAVAILABLE", 503);
    if (path === "/v1/knowledge/retry" || path === "/v1/knowledge/delete") {
      return manageKnowledge(request, env, db, session, path.endsWith("/retry") ? "retry" : "delete");
    }
    if (path === "/v1/knowledge") return uploadKnowledge(request, env, session, db);
    if (path === "/v1/knowledge/search") {
      const query = (await readBody(request, 2000))?.trim();
      if (!query || query.length > 500) return reply("INVALID_INPUT", 400);
      return Response.json({ status: "success", results: await searchKnowledge(env, db, session.store_id, query) });
    }
    const { results } = await db.prepare(
      "SELECT sku, price, stock, active FROM catalog WHERE store_id=? ORDER BY sku",
    ).bind(session.store_id).all<Row>();
    const catalog = results.map((row) => ({ ...row, active: row.active === 1, tenant_id: session.store_id }));
    if (path === "/v1/catalog") return Response.json({ status: "success", catalog });
    let body: unknown;
    try {
      const text = await readBody(request, 16384);
      if (text === null) return reply("PAYLOAD_TOO_LARGE", 413);
      body = JSON.parse(text);
    } catch {
      return reply("INVALID_INPUT", 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply("INVALID_INPUT", 400);
    const input = body as Record<string, unknown>;
    const shipping = input.shipping === null ? null : input.shipping;
    if (!(shipping === null || (typeof shipping === "number" && Number.isSafeInteger(shipping) && shipping >= 0))) {
      return reply("INVALID_INPUT", 400);
    }
    // Shipping is caller-supplied for a local estimate only; a live quote must
    // obtain shipping from a trusted platform adapter.
    const quote = quoteBasket(session.store_id, input.items, catalog, input.budget, shipping);
    return Response.json({ status: quote.status === "invalid" ? "error" : "success", quote },
      { status: quote.status === "invalid" ? 400 : 200 });
  },
};
