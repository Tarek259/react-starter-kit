import assert from "node:assert/strict";
import { test } from "node:test";

import { findAlternatives, quoteBasket, quoteSwap, type CatalogEntry } from "./basket.ts";

const items = [
  { sku: "shirt", quantity: 2 },
  { sku: "pants", quantity: 1 },
];
const catalog: CatalogEntry[] = [
  { tenant_id: "a", sku: "shirt", price: 100, stock: 3, active: true },
  { tenant_id: "a", sku: "pants", price: 200, stock: 1, active: true },
  { tenant_id: "a", sku: "coat", price: 350, stock: 2, active: true },
  { tenant_id: "b", sku: "foreign", price: 1, stock: 20, active: true },
];

const quote = (changes: Record<string, unknown> = {}) =>
  quoteBasket(
    "tenant_id" in changes ? changes.tenant_id : "a",
    "items" in changes ? changes.items : items,
    "catalog" in changes ? changes.catalog : catalog,
    "budget" in changes ? changes.budget : 450,
    ("shipping" in changes ? changes.shipping : 50) as number | null,
  );

const INVALID = { status: "invalid", subtotal: null, total: null };

test("exact budget includes shipping", () => {
  assert.deepEqual(quote(), { status: "within_budget", subtotal: 400, total: 450 });
});

test("over budget", () => {
  assert.deepEqual(quote({ budget: 449 }), {
    status: "over_budget", subtotal: 400, total: 450,
  });
});

test("unknown shipping never claims total", () => {
  assert.deepEqual(quote({ shipping: null }), {
    status: "shipping_unknown", subtotal: 400, total: null,
  });
});

test("unknown/invalid price stock and inactive", () => {
  const cases: Array<[string, unknown]> = [
    ["price", null], ["stock", null], ["stock", 1], ["active", false],
    ["price", true], ["price", -1], ["stock", true], ["active", 1],
  ];
  for (const [field, value] of cases) {
    const c = structuredClone(catalog);
    (c[0] as Record<string, unknown>)[field] = value;
    assert.deepEqual(quote({ catalog: c }), INVALID, `${field}=${String(value)}`);
  }
});

test("foreign sku, duplicate catalog, wrong tenant invalid", () => {
  assert.deepEqual(quote({ items: [{ sku: "foreign", quantity: 1 }] }), INVALID);
  assert.deepEqual(quote({ catalog: [...catalog, structuredClone(catalog[0])] }), INVALID);
  assert.deepEqual(quote({ tenant_id: "b" }), INVALID);
});

test("malformed foreign catalog data does not affect quote", () => {
  const c = [...catalog, { tenant_id: "b", sku: "other", price: -1 } as unknown as CatalogEntry];
  assert.deepEqual(quote({ catalog: c }), {
    status: "within_budget", subtotal: 400, total: 450,
  });
});

test("invalid items and duplicate sku", () => {
  const badItems = [
    null, {}, [null], [{}],
    [{ sku: "shirt", quantity: 0 }],
    [{ sku: "shirt", quantity: -1 }],
    [{ sku: "shirt", quantity: true }],
    // Python rejects 1.0 as float; JS number model cannot distinguish 1.0 from 1.
    [{ sku: 1, quantity: 1 }],
    [{ sku: "", quantity: 1 }],
    [{ sku: "shirt", quantity: 1 }, { sku: "shirt", quantity: 1 }],
  ];
  for (const it of badItems) {
    assert.deepEqual(quote({ items: it }), INVALID, JSON.stringify(it));
  }
});

test("invalid top level and catalog shapes", () => {
  const changes: Array<Record<string, unknown>> = [
    { tenant_id: null }, { tenant_id: "" }, { items: "bad" },
    { catalog: null }, { catalog: {} }, { catalog: [null] }, { catalog: [{}] },
    { budget: null }, { budget: true }, { budget: -1 },
    { shipping: true }, { shipping: -1 }, { shipping: 1.5 },
  ];
  for (const ch of changes) assert.deepEqual(quote(ch), INVALID, JSON.stringify(ch));
});

test("swap recalculates full quote without mutating inputs", () => {
  const replacement = { sku: "coat", quantity: 1 };
  const before = structuredClone({ items, catalog, replacement });
  const result = quoteSwap("a", items, catalog, 500, 50, 1, replacement);
  assert.deepEqual(result, { status: "over_budget", subtotal: 550, total: 600 });
  assert.deepEqual({ items, catalog, replacement }, before);
});

test("swap rejects invalid index/replacement/duplicates", () => {
  const cases: Array<[unknown, unknown]> = [
    [-1, { sku: "coat", quantity: 1 }],
    [2, { sku: "coat", quantity: 1 }],
    [true, { sku: "coat", quantity: 1 }],
    // Python rejects float index 0.0; JS treats 0.0 as integer 0 (documented gap).
    [0, null],
    [1, { sku: "shirt", quantity: 1 }],
    [1, { sku: "foreign", quantity: 1 }],
  ];
  for (const [index, replacement] of cases) {
    const before = structuredClone({ items, catalog, replacement });
    assert.deepEqual(quoteSwap("a", items, catalog, 500, 50, index, replacement), INVALID);
    assert.deepEqual({ items, catalog, replacement }, before);
  }
});

// ---- alternatives (parity with test_alternatives.py) ----

const altCatalog: CatalogEntry[] = [
  { tenant_id: "a", sku: "shirt", price: 100, stock: 3, active: true },
  { tenant_id: "a", sku: "pants", price: 100, stock: 1, active: true },
  { tenant_id: "a", sku: "tee", price: 80, stock: 2, active: true },
  { tenant_id: "a", sku: "top", price: 70, stock: 2, active: true },
  { tenant_id: "a", sku: "coat", price: 200, stock: 2, active: true },
  { tenant_id: "a", sku: "sold", price: 10, stock: 1, active: true },
  { tenant_id: "b", sku: "foreign", price: 1, stock: 10, active: true },
];

test("rank valid alternatives by full total", () => {
  const before = structuredClone({ items, catalog: altCatalog });
  const result = findAlternatives(
    "a", items, altCatalog, 300, 20, 0,
    ["shirt", "tee", "top", "coat", "sold", "foreign", "pants", "tee"],
  );
  assert.deepEqual(result, [
    { sku: "top", total: 260 },
    { sku: "tee", total: 280 },
  ]);
  assert.deepEqual({ items, catalog: altCatalog }, before);
});

test("unknown shipping cannot confirm budget", () => {
  assert.deepEqual(findAlternatives("a", items, altCatalog, 300, null, 0, ["tee"]), []);
});

test("invalid index and candidates", () => {
  assert.deepEqual(findAlternatives("a", items, altCatalog, 300, 20, true, ["tee"]), []);
  assert.deepEqual(findAlternatives("a", items, altCatalog, 300, 20, 0, null), []);
});

test("equal totals sorted by sku", () => {
  const c = structuredClone(altCatalog);
  c[3].price = 80;
  const result = findAlternatives("a", items, c, 300, 20, 0, ["top", "tee"]);
  assert.deepEqual(result.map((r) => r.sku), ["tee", "top"]);
});
