import "server-only";

import { AuthorizationError } from "@/lib/api/errors";
import { featureUnavailableMessage, hasFeature } from "@/lib/business-type";

/**
 * BT port shim for posmic's entitlements (packages/core/src/entitlements, sales/sale-features). Posify has no plans:
 * a feature is open when `hasFeature(key)` says so (a shared switch, or a type-only feature of the shop's type).
 * Posmic plan features every Posify shop has (promotions, …) are always open.
 */

const ALWAYS_OPEN: ReadonlySet<string> = new Set(["sales.promotions", "inventory.batches", "inventory.transfers", "purchasing.orders"]);

/** BT port wave 2: posmic plan features that are a shared Settings switch in Posify (lib/business-type/type-defaults.ts). */
export const PLAN_FEATURE_SWITCHES: Readonly<Record<string, string>> = { "sales.price_lists": "pricelists", "sales.orders": "orders", "digital.goods": "digital", "crm.b2b_portal": "b2b" };

export async function tenantHasFeature(key: string, ..._rest: unknown[]): Promise<boolean> {
  if (ALWAYS_OPEN.has(key)) return true;
  return hasFeature(PLAN_FEATURE_SWITCHES[key] ?? key);
}

/** The 403 a closed feature answers with (posmic's MODULE_DISABLED). */
export function featureRefusal(key: string): AuthorizationError {
  return new AuthorizationError(featureUnavailableMessage(PLAN_FEATURE_SWITCHES[key] ?? key));
}
