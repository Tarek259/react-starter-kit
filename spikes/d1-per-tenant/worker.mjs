// Spike worker: per-company D1 bindings resolved from server-side registry mapping.
const ROUTES = { central: "DB_CENTRAL", "org-a": "DB_ORG_A" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const org = url.searchParams.get("org") || "central";
    const binding = ROUTES[org];
    if (!binding || !env[binding]) {
      return Response.json(
        { status: "error", code: "NO_DB_BINDING", org },
        { status: 404 },
      );
    }
    const db = env[binding];
    if (url.pathname === "/catalog") {
      const { results } = await db
        .prepare("SELECT sku, name FROM catalog ORDER BY sku")
        .all();
      return Response.json({ status: "success", org, db: binding, rows: results });
    }
    if (url.pathname === "/installations") {
      const { results } = await db
        .prepare("SELECT installation_id, store_id, status FROM installations")
        .all();
      return Response.json({ status: "success", org, db: binding, rows: results });
    }
    return Response.json({ status: "error", code: "NOT_FOUND" }, { status: 404 });
  },
};
