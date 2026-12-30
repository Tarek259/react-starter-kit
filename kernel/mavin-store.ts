import snapshot from "../data/mavin_catalog.json" with { type: "json" };
import { findAlternatives, quoteBasket } from "./basket.ts";
import type { CatalogEntry } from "./basket.ts";

export interface StoreVariant {
  product_id: string;
  title: string;
  category: string;
  options: Record<string, string>;
}

export interface StoreData {
  tenant_id: string;
  catalog: CatalogEntry[];
  variants: Record<string, StoreVariant>;
  shipping: Record<string, number>;
}

function piastres(amount: number): number {
  const scaled = amount * 100;
  const rounded = Math.round(scaled);
  if (!Number.isFinite(scaled) || rounded < 0 || !Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 0.000001) {
    throw new Error("Invalid EGP amount");
  }
  return rounded;
}

// Local snapshot only. Stock and shipping are synthetic.
export function loadMavinStore(): StoreData {
  const catalog: CatalogEntry[] = [];
  const variants: Record<string, StoreVariant> = {};
  for (const product of snapshot.products) {
    for (const variant of product.variants) {
      catalog.push({
        tenant_id: "mavin", sku: variant.id, price: piastres(variant.price_egp),
        stock: variant.mock_stock, active: variant.source_available === true,
      });
      variants[variant.id] = {
        product_id: product.id, title: product.title, category: product.category,
        options: variant.options,
      };
    }
  }
  const shipping = Object.fromEntries(Object.entries(snapshot.mock_shipping_egp).map(([city, price]) => [city, piastres(price)]));
  return { tenant_id: "mavin", catalog, variants, shipping };
}

export function quoteMavin(items: unknown, budget: number, city: string) {
  const store = loadMavinStore();
  return quoteBasket(store.tenant_id, items, store.catalog, budget, store.shipping[city] ?? null);
}

export function alternativesMavin(items: unknown, budget: number, city: string, index: number) {
  const store = loadMavinStore();
  if (!Array.isArray(items) || !Number.isInteger(index) || index < 0 || index >= items.length) return [];
  const original = store.variants[items[index]?.sku];
  if (!original) return [];
  const size = original.options.Size;
  const candidates = Object.entries(store.variants).filter(([, variant]) =>
    variant.category === original.category && variant.product_id !== original.product_id &&
    (size === undefined || variant.options.Size === size)
  ).map(([sku]) => sku);
  return findAlternatives(store.tenant_id, items, store.catalog, budget, store.shipping[city] ?? null, index, candidates);
}
