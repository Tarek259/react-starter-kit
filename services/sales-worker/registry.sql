CREATE TABLE organizations (id TEXT PRIMARY KEY, db_binding TEXT NOT NULL UNIQUE, status TEXT NOT NULL);
CREATE TABLE stores (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), status TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, scope TEXT NOT NULL);
