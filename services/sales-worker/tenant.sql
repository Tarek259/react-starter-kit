CREATE TABLE catalog (
  store_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  price INTEGER,
  stock INTEGER,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  PRIMARY KEY (store_id, sku)
);
