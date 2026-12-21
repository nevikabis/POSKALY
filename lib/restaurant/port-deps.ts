import "server-only";

import { ApiError } from "@/lib/api/errors";
import { hasFeature } from "@/lib/business-type";

/**
 * BT port wave 8: posmic's entitlements as the restaurant reads them (packages/core/src/entitlements,
 * sales/sale-features). Posify has no plans: the restaurant vertical is open when the shop's type names it
 * (`hasFeature("restaurant")`: restaurant, cafe, quick service), and every plan feature inside it (service
 * charge, tips, modifiers) is open with it. Plan limits (`assertEntitlement`) do not exist.
 */

export const RESTAURANT_FEATURE = "restaurant";

export async function tenantHasModule(module: string): Promise<boolean> {
  return hasFeature(module);
}

/** A restaurant plan feature ("restaurant.tips", "restaurant.service_charge", "sales.modifiers"): open with the vertical. */
export async function tenantHasFeature(_feature: string): Promise<boolean> {
  return hasFeature(RESTAURANT_FEATURE);
}

export async function assertEntitlement(_ctx: unknown, _limit: string, _n = 1): Promise<void> {}

/** The 403 a closed feature answers with (posmic's MODULE_DISABLED). */
export function featureRefusal(feature: string, module = RESTAURANT_FEATURE): ApiError {
  const refusal = new ApiError("This feature is not available for this type of business.", 403, "MODULE_DISABLED");
  refusal.details = { module, feature };
  return refusal;
}

/** Throws the 403 unless the shop's type is a restaurant one. */
export async function assertRestaurant(): Promise<void> {
  if (!(await hasFeature(RESTAURANT_FEATURE))) throw featureRefusal(RESTAURANT_FEATURE);
}
