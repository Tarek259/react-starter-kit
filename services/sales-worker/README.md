# Sales Worker local integration

Run from this directory with Node 26:

~~~sh
npm ci
npm test
~~~

The test bundles the Worker and starts Miniflare with a registry D1 and two tenant D1 databases. It checks bearer-token lookup, tenant routing, catalog access, quote calculation and revocation. SQL schemas are in registry.sql and tenant.sql.

The registry stores hashes of opaque session tokens. The test seeds synthetic tokens. A production login and installation flow must securely issue and revoke sessions. Bindings are resolved from the trusted registry and an explicit allowlist. New bindings currently require deployment configuration.

The quote endpoint accepts a shipping estimate for local testing. Before live quotes, obtain shipping from the platform adapter and persist consent-bound actions with durable reconciliation. This Worker has no public installation, billing, production deployment configuration or live store credentials.
