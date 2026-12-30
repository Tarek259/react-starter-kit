CREATE TABLE catalog (
  store_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  price INTEGER,
  stock INTEGER,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  PRIMARY KEY (store_id, sku)
);
CREATE TABLE knowledge_documents (
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, object_key TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE knowledge_chunks (
  id TEXT PRIMARY KEY, document_id TEXT NOT NULL, store_id TEXT NOT NULL, content TEXT NOT NULL
);
CREATE INDEX knowledge_chunks_store ON knowledge_chunks(store_id, document_id);
