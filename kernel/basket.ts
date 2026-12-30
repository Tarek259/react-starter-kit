/**
 * Deterministic basket quotes — TypeScript parity port of
 * AI Sales/prototype/basket.py. All money is integer piastres.
 * The model never performs arithmetic or decides availability.
 */

export type QuoteStatus = "invalid" | "shipping_unknown" | "within_budget" | "over_budget";

export interface Quote {
  status: QuoteStatus;
  subtotal: number | null;
  total: number | null;
}

export interface CatalogEntry {
  tenant_id: string;
  sku: string;
  price: number | null;
  stock: number | null;
  active: boolean;
  [key: string]: unknown;
}

export interface BasketItem {
  sku: string;
  quantity: number;
}

export interface Alternative {
  sku: string;
  total: number;
}

function nonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function invalid(): Quote {
  return { status: "invalid", subtotal: null, total: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function quoteBasket(
  tenantId: unknown,
  items: unknown,
  catalog: unknown,
  budget: unknown,
  shipping: number | null,
): Quote {
  if (
    !identifier(tenantId) ||
    !Array.isArray(items) ||
    !Array.isArray(catalog) ||
    !nonNegativeInt(budget) ||
    !(shipping === null || nonNegativeInt(shipping))
  ) {
    return invalid();
  }

  // Validate catalog records without returning any of their contents.
  for (const raw of catalog) {
    if (!isRecord(raw) || !identifier(raw.tenant_id)) return invalid();
    if (raw.tenant_id !== tenantId) continue;
    if (
      !identifier(raw.sku) ||
      !("price" in raw) ||
      !("stock" in raw) ||
      typeof raw.active !== "boolean" ||
      (raw.price !== null && !nonNegativeInt(raw.price)) ||
      (raw.stock !== null && !nonNegativeInt(raw.stock))
    ) {
      return invalid();
    }
  }

  const seen = new Set<string>();
  let subtotal = 0;
  for (const rawItem of items) {
    if (
      !isRecord(rawItem) ||
      !identifier(rawItem.sku) ||
      typeof rawItem.quantity !== "number" ||
      !Number.isInteger(rawItem.quantity) ||
      rawItem.quantity <= 0
    ) {
      return invalid();
    }
    const item = rawItem as unknown as BasketItem;
    const sku = item.sku;
    if (seen.has(sku)) return invalid();
    seen.add(sku);

    const matches = catalog.filter(
      (e): e is CatalogEntry =>
        isRecord(e) && e.tenant_id === tenantId && (e as CatalogEntry).sku === sku,
    );
    if (matches.length !== 1) return invalid();
    const entry = matches[0];
    if (
      !entry.active ||
      entry.price === null ||
      entry.stock === null ||
      entry.stock < item.quantity
    ) {
      return invalid();
    }
    subtotal += entry.price * item.quantity;
  }

  if (shipping === null) {
    return { status: "shipping_unknown", subtotal, total: null };
  }
  const total = subtotal + shipping;
  return {
    status: total <= budget ? "within_budget" : "over_budget",
    subtotal,
    total,
  };
}

export function quoteSwap(
  tenantId: unknown,
  items: unknown,
  catalog: unknown,
  budget: unknown,
  shipping: number | null,
  index: unknown,
  replacement: unknown,
): Quote {
  if (
    !Array.isArray(items) ||
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= items.length
  ) {
    return invalid();
  }
  const swapped = [...items];
  swapped[index as number] = replacement;
  return quoteBasket(tenantId, swapped, catalog, budget, shipping);
}

export function findAlternatives(
  tenantId: unknown,
  items: unknown,
  catalog: unknown,
  budget: unknown,
  shipping: number | null,
  index: unknown,
  candidateSkus: unknown,
): Alternative[] {
  if (
    !Array.isArray(items) ||
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= items.length ||
    !isRecord(items[index]) ||
    !Array.isArray(candidateSkus)
  ) {
    return [];
  }

  const original = items[index] as Record<string, unknown>;
  const quantity = original.quantity;
  const results: Alternative[] = [];
  const seen = new Set<string>();
  for (const rawSku of candidateSkus) {
    if (
      !identifier(rawSku) ||
      rawSku === original.sku ||
      seen.has(rawSku)
    ) {
      continue;
    }
    seen.add(rawSku);
    const replacement = { sku: rawSku, quantity };
    const quote = quoteSwap(
      tenantId, items, catalog, budget, shipping, index, replacement,
    );
    if (quote.status === "within_budget" && quote.total !== null) {
      results.push({ sku: rawSku, total: quote.total });
    }
  }
  return results.sort((a, b) =>
    a.total === b.total ? (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0) : a.total - b.total,
  );
}
