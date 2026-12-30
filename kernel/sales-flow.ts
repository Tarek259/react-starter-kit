import { quoteBasket } from "./basket.ts";
import type { BasketItem } from "./basket.ts";
import { executeAction, issueQuote } from "./deal-state.ts";
import type { DealState } from "./deal-state.ts";
import type { StoreData } from "./mavin-store.ts";

interface QuoteRequest {
  state: DealState;
  store: StoreData;
  tenantId: string;
  items: BasketItem[];
  budget: number;
  city: string;
  now: number;
}

function failure(code: string) {
  return { status: "error" as const, code };
}

async function prepare(request: QuoteRequest) {
  const { state, store, tenantId, items, budget, city } = request;
  if (state.tenant_id !== tenantId || store.tenant_id !== tenantId) return failure("TENANT_MISMATCH");
  if (state.handoff_paused) return failure("HANDOFF_REQUIRED");
  const quote = quoteBasket(tenantId, items, store.catalog, budget, store.shipping[city] ?? null);
  if (quote.status === "invalid") return failure("INVALID_INPUT");
  if (quote.status === "shipping_unknown") return failure("MISSING_SHIPPING");
  if (quote.status === "over_budget") return failure("OVER_BUDGET");
  const lines = items.map(({ sku, quantity }) => ({
    sku, quantity, price: store.catalog.find((entry) => entry.tenant_id === tenantId && entry.sku === sku)?.price,
  }));
  const payload = JSON.stringify({ tenantId, city, budget, lines, quote });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { status: "success" as const, quote, fingerprint };
}

export async function propose(request: QuoteRequest & { ttlSeconds: number }) {
  const prepared = await prepare(request);
  if (prepared.status === "error") return prepared;
  const result = issueQuote(request.state, request.tenantId, {
    fingerprint: prepared.fingerprint, now: request.now, ttlSeconds: request.ttlSeconds,
  });
  return { ...result, quote: prepared.quote, fingerprint: prepared.fingerprint };
}

// The injected executor is synchronous and local. Live platform writes require
// a durable asynchronous action boundary and reconciliation.
export async function executeWithReverify(request: QuoteRequest & {
  actionKey: string;
  quoteVersion: number;
  fingerprint: string;
  executor: () => unknown;
}) {
  const prepared = await prepare(request);
  if (prepared.status === "error") return prepared;
  if (prepared.fingerprint !== request.state.quote?.fingerprint) {
    const remaining = (request.state.quote?.expires_at ?? 0) - request.now;
    if (Number.isSafeInteger(remaining) && remaining > 0) {
      issueQuote(request.state, request.tenantId, {
        fingerprint: prepared.fingerprint, now: request.now, ttlSeconds: remaining,
      });
    } else {
      request.state.consent = null;
    }
    return { ...failure("STALE_QUOTE"), quote: prepared.quote, fingerprint: prepared.fingerprint };
  }
  return executeAction(request.state, request.tenantId, request);
}
