/**
 * Tenant registry kernel — TypeScript parity port of
 * AI Sales/prototype/tenant_registry.py.
 *
 * Central registry (organizations/stores/installations) + per-store data
 * namespaces. Tenant context is always derived server-side from the
 * installation record; callers never supply it. In-memory and synthetic
 * only; the Workers/D1 implementation keeps this exact contract.
 */

export const ALLOWED_SCOPES = new Set([
  "catalog:read",
  "catalog:write",
  "cart:write",
  "orders:read",
  "webhooks:receive",
]);

export type ResultCode =
  | "OK"
  | "INVALID_INPUT"
  | "DUPLICATE_ID"
  | "ORG_NOT_FOUND"
  | "ORG_SUSPENDED"
  | "STORE_NOT_FOUND"
  | "INSTALLATION_NOT_FOUND"
  | "INSTALLATION_REVOKED"
  | "SCOPE_DENIED"
  | "CONTEXT_UNVERIFIED"
  | "TENANT_MISMATCH";

export interface Result {
  status: "success" | "error";
  code: ResultCode;
  summary: string;
  next_actions: string[];
  [key: string]: unknown;
}

export interface TenantContext {
  installation_id: string;
  org_id: string;
  store_id: string;
  scopes: string[];
  db_route: string;
}

interface Org {
  name: string;
  status: "active" | "suspended";
}
interface Store {
  org_id: string;
  platform: string;
}
interface Installation {
  store_id: string;
  scopes: string[];
  status: "active" | "revoked";
}
type CatalogEntry = Record<string, unknown>;

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

function ok(summary: string, extra: Record<string, unknown> = {}): Result {
  return { status: "success", code: "OK", summary, next_actions: [], ...extra };
}

function deny(code: ResultCode, summary: string, next_actions: string[]): Result {
  return { status: "error", code, summary, next_actions };
}

export class TenantRegistry {
  private orgs = new Map<string, Org>();
  private stores = new Map<string, Store>();
  private installations = new Map<string, Installation>();
  private catalogs = new Map<string, CatalogEntry[]>();

  registryRoute(): string {
    return "d1://central-registry";
  }

  dbRoute(orgId: string): string {
    return `d1://${orgId}`;
  }

  createOrg(orgId: unknown, name: unknown): Result {
    if (!identifier(orgId) || !identifier(name)) {
      return deny("INVALID_INPUT", "org_id and name are required.", ["fix identifiers"]);
    }
    if (this.orgs.has(orgId)) {
      return deny("DUPLICATE_ID", "Organization already exists.", ["stop"]);
    }
    this.orgs.set(orgId, { name, status: "active" });
    return ok("Organization created.", { org_id: orgId });
  }

  createStore(orgId: unknown, storeId: unknown, platform: unknown): Result {
    if (!identifier(orgId) || !identifier(storeId) || !identifier(platform)) {
      return deny("INVALID_INPUT", "org_id, store_id and platform are required.", [
        "fix identifiers",
      ]);
    }
    const org = this.orgs.get(orgId);
    if (!org) return deny("ORG_NOT_FOUND", "Organization not found.", ["create org first"]);
    if (org.status === "suspended") {
      return deny("ORG_SUSPENDED", "Organization is suspended.", ["resolve suspension first"]);
    }
    if (this.stores.has(storeId)) {
      return deny("DUPLICATE_ID", "Store already exists.", ["stop"]);
    }
    this.stores.set(storeId, { org_id: orgId, platform });
    this.catalogs.set(storeId, []);
    return ok("Store created.", { store_id: storeId, org_id: orgId });
  }

  install(storeId: unknown, installationId: unknown, scopes: unknown): Result {
    if (!identifier(storeId) || !identifier(installationId)) {
      return deny("INVALID_INPUT", "store_id and installation_id are required.", [
        "fix identifiers",
      ]);
    }
    const store = this.stores.get(storeId);
    if (!store) return deny("STORE_NOT_FOUND", "Store not found.", ["create store first"]);
    if (this.orgs.get(store.org_id)?.status === "suspended") {
      return deny("ORG_SUSPENDED", "Organization is suspended.", ["resolve suspension first"]);
    }
    if (this.installations.has(installationId)) {
      return deny("DUPLICATE_ID", "Installation already exists.", ["stop"]);
    }
    if (
      !Array.isArray(scopes) ||
      scopes.length === 0 ||
      !scopes.every((s) => typeof s === "string" && ALLOWED_SCOPES.has(s))
    ) {
      return deny("SCOPE_DENIED", "Scopes must be a nonempty allowlisted subset.", [
        "request least-privilege scopes",
      ]);
    }
    this.installations.set(installationId, {
      store_id: storeId,
      scopes: [...(scopes as string[])],
      status: "active",
    });
    return ok("Installation created.", { installation_id: installationId });
  }

  revokeInstallation(installationId: unknown): Result {
    if (!identifier(installationId) || !this.installations.has(installationId)) {
      return deny("INSTALLATION_NOT_FOUND", "Installation not found.", ["stop"]);
    }
    this.installations.get(installationId)!.status = "revoked";
    return ok("Installation revoked.", { installation_id: installationId });
  }

  suspendOrg(orgId: unknown): Result {
    const org = identifier(orgId) ? this.orgs.get(orgId) : undefined;
    if (!org) return deny("ORG_NOT_FOUND", "Organization not found.", ["stop"]);
    org.status = "suspended";
    return ok("Organization suspended.", { org_id: orgId });
  }

  resolveContext(installationId: unknown): Result & Partial<TenantContext> {
    if (!identifier(installationId)) {
      return deny("INSTALLATION_NOT_FOUND", "Installation not found.", ["abort"]);
    }
    const inst = this.installations.get(installationId);
    if (!inst) return deny("INSTALLATION_NOT_FOUND", "Installation not found.", ["abort"]);
    if (inst.status !== "active") {
      return deny("INSTALLATION_REVOKED", "Installation revoked.", ["abort", "reinstall"]);
    }
    const store = this.stores.get(inst.store_id)!;
    if (this.orgs.get(store.org_id)?.status === "suspended") {
      return deny("ORG_SUSPENDED", "Organization suspended.", ["abort"]);
    }
    return ok("Tenant context derived server-side.", {
      installation_id: installationId,
      org_id: store.org_id,
      store_id: inst.store_id,
      scopes: [...inst.scopes],
      db_route: this.dbRoute(store.org_id),
    });
  }

  private verified(ctx: unknown): { context?: TenantContext; error?: Result } {
    if (
      !ctx ||
      typeof ctx !== "object" ||
      !identifier((ctx as { installation_id?: unknown }).installation_id)
    ) {
      return {
        error: deny("CONTEXT_UNVERIFIED", "No server-derived installation context.", [
          "resolve_context first",
        ]),
      };
    }
    const resolved = this.resolveContext(
      (ctx as { installation_id: string }).installation_id,
    );
    if (resolved.status !== "success") return { error: resolved };
    return { context: resolved as unknown as TenantContext };
  }

  putCatalogEntry(ctx: unknown, entry: unknown): Result {
    const { context, error } = this.verified(ctx);
    if (error) return error;
    if (!context!.scopes.includes("catalog:write")) {
      return deny("SCOPE_DENIED", "catalog:write scope required.", ["stop"]);
    }
    if (!entry || typeof entry !== "object" || !identifier((entry as { sku?: unknown }).sku)) {
      return deny("INVALID_INPUT", "Catalog entry needs a sku.", ["fix entry"]);
    }
    const e = entry as CatalogEntry;
    if (e.store_id !== undefined && e.store_id !== context!.store_id) {
      return deny("TENANT_MISMATCH", "Entry belongs to another store.", ["abort"]);
    }
    const stored: CatalogEntry = { ...e, store_id: context!.store_id };
    this.catalogs.get(context!.store_id)!.push(stored);
    return ok("Catalog entry stored in tenant namespace.", { entry: stored });
  }

  listCatalog(ctx: unknown): CatalogEntry[] {
    const { context, error } = this.verified(ctx);
    if (error) return [];
    return this.catalogs.get(context!.store_id)!.map((e) => ({ ...e }));
  }
}
