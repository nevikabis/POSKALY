import "server-only";

import { ApiError } from "@/lib/api/errors";
import { couponsSwitchedOnIn } from "@/lib/settings/sections/marketing";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Settings → Marketing → Coupons (docs/CRM_PLAN.md D4, P1): the one switch
 * for coupons, off for a new business, as gift cards'
 * (lib/gift-cards/gift-card-switch.ts).
 *
 * Off, the menu leaves Marketing → Coupons out (lib/navigation/nav-features.ts),
 * the page says coupons are off, and the server refuses every coupon route
 * and every sale carrying a coupon (`assertCouponsOn`). Coupons already made
 * keep their rules and uses for when it is on again; a void or a return of a
 * sale that used one still gives that use back.
 */

export const COUPONS_OFF_MESSAGE = "Coupons are switched off in Settings → Marketing";

/** A coupon action refused while coupons are switched off: 409 `COUPONS_OFF`. */
export class CouponsOffError extends ApiError {
  constructor() {
    super(COUPONS_OFF_MESSAGE, 409, "COUPONS_OFF");
    this.name = "CouponsOffError";
  }
}

type SettingsLike = { marketing?: unknown };

/** Whether coupons are switched on, from the given settings or the request's read. */
export async function couponsSwitchedOn(settings?: SettingsLike): Promise<boolean> {
  return couponsSwitchedOnIn((settings ?? (await getSettingsLean())).marketing);
}

/** Refuses (`CouponsOffError`) while coupons are switched off. */
export async function assertCouponsOn(settings?: SettingsLike): Promise<void> {
  if (!(await couponsSwitchedOn(settings))) throw new CouponsOffError();
}
