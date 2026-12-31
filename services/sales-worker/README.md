# Sales Worker local integration

Run from this directory with Node 26:

~~~sh
npm ci
npm run typecheck
npm test
~~~

The test bundles the Worker and starts Miniflare with a registry D1 and two tenant D1 databases. It checks bearer-token lookup, tenant routing, catalog access, quote calculation and revocation. SQL schemas are in registry.sql and tenant.sql.

The registry stores hashes of opaque session tokens. The test seeds synthetic tokens. A production login and installation flow must securely issue and revoke sessions. Bindings are resolved from the trusted registry and an explicit allowlist. New bindings currently require deployment configuration.

The quote endpoint accepts a shipping estimate for local testing. Before live quotes, obtain shipping from the platform adapter and persist consent-bound actions with durable reconciliation. This Worker has no public installation, billing, production deployment configuration or live store credentials.

## Knowledge pipeline

POST text/plain to /v1/knowledge with a knowledge:write session. The Worker stores the source in R2 and queues indexing. The consumer splits text into chunks and stores them in the tenant database. POST a plain-text query to /v1/knowledge/search with knowledge:read. The local integration test exercises R2, Queues, indexing, search, deletion and tenant isolation.

POST a document ID to /v1/knowledge/retry or /v1/knowledge/delete with knowledge:write. Deletion hides the document immediately and removes its source and chunks. Retry pending documents if enqueueing fails.

Without AI and VECTORS bindings, search uses a bounded-result SQL substring query. With both configured, indexing and search use BGE-M3 embeddings and the store namespace in Vectorize. Existing documents indexed in lexical mode need reindexing before switching to vectors. Configure the Vectorize index dimensions to match the model. Semantic search and live Cloudflare bindings remain unverified in this local test. Deletion tombstones the document in D1 and requests deletion of its vector IDs. A concurrent indexer checks the tombstone after writing and requests cleanup again. Vectorize mutations are asynchronous; monitor and reconcile deletion completion in production.

The worker currently supports text documents up to 32 KiB. PDF extraction, versioned updates, production session issuance, durable queue recovery and deployment configuration remain to be implemented.

## Cloudflare staging

The isolated staging deployment uses wrangler.staging.jsonc. Run the remote smoke test from the repository root with an authorized Wrangler login:

~~~sh
python3 services/sales-worker/staging-smoke.py
~~~

The test creates temporary synthetic organizations and sessions in the staging registry, uploads a synthetic Arabic document, waits for semantic retrieval, checks cross-tenant isolation, deletes the document and checks Vectorize by ID. It removes the temporary registry records afterward. The test uses remote Cloudflare resources and may incur usage charges.
