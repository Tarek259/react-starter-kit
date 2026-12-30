import { quoteBasket } from "../../kernel/basket.ts";

interface Statement {
  bind(...values: (string | number)[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
interface Database {
  prepare(sql: string): Statement;
}
interface Environment {
  REGISTRY: Database;
  TENANT_A?: Database;
  TENANT_B?: Database;
}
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
  async fetch(request: Request, env: Environment): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (!((path === "/v1/catalog" && request.method === "GET") ||
      (path === "/v1/quotes" && request.method === "POST"))) return reply("NOT_FOUND", 404);
    const authorization = request.headers.get("Authorization");
    const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
    if (!token) return reply("UNAUTHENTICATED", 401);
    const session = await env.REGISTRY.prepare(
      "SELECT o.id AS org_id, s.id AS store_id, o.db_binding, t.scope FROM sessions t " +
      "JOIN stores s ON s.id=t.store_id JOIN organizations o ON o.id=s.org_id " +
      "WHERE t.token_hash=? AND t.revoked=0 AND t.expires_at>? AND s.status='active' AND o.status='active'",
    ).bind(await hashToken(token), Math.floor(Date.now() / 1000)).first<Session>();
    if (!session) return reply("UNAUTHENTICATED", 401);
    if (session.scope !== "catalog:read") return reply("SCOPE_DENIED", 403);
    // Only configured bindings can be selected. The client never chooses a database.
    const db = session.db_binding === "TENANT_A" ? env.TENANT_A :
      session.db_binding === "TENANT_B" ? env.TENANT_B : undefined;
    if (!db) return reply("TENANT_DATABASE_UNAVAILABLE", 503);
    const { results } = await db.prepare(
      "SELECT sku, price, stock, active FROM catalog WHERE store_id=? ORDER BY sku",
    ).bind(session.store_id).all<Row>();
    const catalog = results.map((row) => ({ ...row, active: row.active === 1, tenant_id: session.store_id }));
    if (path === "/v1/catalog") return Response.json({ status: "success", catalog });
    let body: unknown;
    try {
      const text = await request.text();
      if (text.length > 16384) return reply("PAYLOAD_TOO_LARGE", 413);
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
