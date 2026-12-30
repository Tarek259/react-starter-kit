# Spike: per-company D1 bindings routing + isolation (30 Dec 2026)

Validates the adopted topology (Notion 23 + owner decision): one central D1
registry and one D1 database per company, selected through static Worker
bindings. D1 bindings are deployment-time config; the Worker maps the
server-derived org id to its binding (`ROUTES`), never to a client-supplied
database name.

## Run

```bash
cd spikes/d1-per-tenant
npm install
npm test
```

Uses Miniflare v3 (v4 changed its options schema). The test creates two
in-memory D1 databases (`DB_CENTRAL`, `DB_ORG_A`), seeds them, dispatches
requests, and asserts:

1. central registry rows are read from `DB_CENTRAL`;
2. company catalog rows are read from `DB_ORG_A`;
3. an org without a binding fails closed with `NO_DB_BINDING` (404).

Cloudflare documented limit: ~5,000 D1 bindings per Worker script, so the
free-tier 9-company ceiling is not a binding-count problem. Adding a company
still requires its binding in wrangler config + deploy; the exit plan for
many companies is in the parent project's MDP plan.
