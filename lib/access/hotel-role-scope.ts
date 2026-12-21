import "server-only";

import { GYM_TYPE_FEATURE, gymHiddenPermissions, HOTEL_TYPE_FEATURE, hotelHiddenPermissions } from "@/lib/access/hotel-permission-scope";
import { hasFeature } from "@/lib/business-type";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";

/**
 * Posmic D-845: the permission keys a hotel shop's Staff → Roles leaves out and "New permissions to review" does not ask
 * for (lib/access/hotel-permission-scope.ts), from what Posify has on for it: posmic's plan modules and features are
 * Posify's business-type features and setting switches. None for any other business type.
 */
export async function hiddenRolePermissionsForShop(): Promise<string[]> {
  // Gym & Club fixes (E21): a gym's grid leaves out other trades' groups it does not have.
  if (await hasFeature(GYM_TYPE_FEATURE)) {
    const on = new Map<string, boolean>();
    for (const feature of ["catering.events", HOTEL_TYPE_FEATURE, "laundry.garments", "clinic.records", "installments"]) on.set(feature, await hasFeature(feature));
    on.set("restaurant", !(await hiddenNavFeatures()).includes("restaurant"));
    return [...gymHiddenPermissions((feature) => on.get(feature) ?? true)];
  }
  if (!(await hasFeature(HOTEL_TYPE_FEATURE))) return [];
  const hidden = await hiddenNavFeatures();
  const on = new Map<string, boolean>([
    ["module:restaurant", !hidden.includes("restaurant")],
    ["module:catering", await hasFeature("catering.events")],
    ["feature:appointments.booking", await hasFeature("appointments.booking")],
    ["feature:sales.memberships", await hasFeature("memberships")],
    ["feature:sales.quotations", !hidden.includes("quotations")],
    ["feature:sales.orders", await hasFeature("orders")],
    ["feature:sales.gift_cards", !hidden.includes("giftCards")],
    ["feature:sales.loyalty", await hasFeature("loyalty")],
    ["feature:pos.kiosk", !hidden.includes("kiosk")],
  ]);
  return [...hotelHiddenPermissions({ isOn: (kind, key) => on.get(`${kind}:${key}`) ?? true })];
}
