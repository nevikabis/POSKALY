import { AuthorizationError, type ApiError } from "@/lib/api/errors";
import { featureUnavailableMessage, hasFeature } from "@/lib/business-type";
import { hrOn } from "@/lib/hr/hr-switch";

/**
 * BT port wave 5: posmic's plan entitlements (`tenantHasFeature`) and the sale path's `featureRefusal`. Posify has no
 * plans: a posmic plan feature maps to a business-type feature key (`hasFeature`). Appointments and the queue are the
 * `services` vertical's; clinic records are the clinic type's own (`clinic.records`).
 */
const FEATURE_KEYS: Record<string, string> = {
  "clinic.records": "clinic.records",
  // BT port wave 2: posmic plan features that are shared Settings switches here (type-defaults.ts).
  "sales.price_lists": "pricelists",
  "sales.orders": "orders",
  // BT port wave 4: installments are the electronics_installments type's own (posmic: a plan feature and a regulated licence).
  "sales.installments": "installments",
  // BT port wave 3: posmic plan features that are shared Settings switches here (type-defaults.ts).
  "digital.goods": "digital",
  "crm.b2b_portal": "b2b",
  // BT port wave 6: memberships are a shared switch (type-defaults.ts).
  "sales.memberships": "memberships",
};

/**
 * Catering port (D-805): posmic's plan modules as catering reads them. `catering` is the catering type's own (`catering.events`);
 * `hrm` is Posify's HR switch (Settings → HR); `inventory` is always on.
 */
export async function tenantHasModule(module: string, ..._rest: unknown[]): Promise<boolean> {
  if (module === "catering") return hasFeature("catering.events");
  if (module === "hrm") return hrOn();
  if (module === "inventory") return true;
  return hasFeature(module);
}

export async function tenantHasFeature(feature: string, ..._rest: unknown[]): Promise<boolean> {
  return hasFeature(FEATURE_KEYS[feature] ?? feature);
}

export function featureRefusal(feature: string, _module?: string): ApiError {
  return new AuthorizationError(featureUnavailableMessage(FEATURE_KEYS[feature] ?? feature));
}
