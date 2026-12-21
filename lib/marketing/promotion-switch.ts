import "server-only";

import { ApiError } from "@/lib/api/errors";
import { promotionsSwitchedOnIn } from "@/lib/settings/sections/marketing";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Settings → Marketing → Promotions (docs/CRM_PLAN.md P42): the one switch
 * for automatic offers, off for a new business, as coupons'
 * (lib/marketing/coupon-switch.ts).
 *
 * Off, the menu leaves Marketing → Promotions out (lib/navigation/nav-features.ts),
 * the page says promotions are off, the server refuses every promotion route
 * (`assertPromotionsOn`), and no sale, quote or till cart has an offer worked
 * into it: every price is what it was before promotions existed. Offers
 * already made keep their rules for when it is on again; a return of a sale
 * one was worked into still gives back the line's net price.
 */

export const PROMOTIONS_OFF_MESSAGE = "Promotions are switched off in Settings → Marketing";

/** A promotion action refused while promotions are switched off: 409 `PROMOTIONS_OFF`. */
export class PromotionsOffError extends ApiError {
  constructor() {
    super(PROMOTIONS_OFF_MESSAGE, 409, "PROMOTIONS_OFF");
    this.name = "PromotionsOffError";
  }
}

type SettingsLike = { marketing?: unknown };

/** Whether promotions are switched on, from the given settings or the request's read. */
export async function promotionsSwitchedOn(settings?: SettingsLike): Promise<boolean> {
  return promotionsSwitchedOnIn((settings ?? (await getSettingsLean())).marketing);
}

/** Refuses (`PromotionsOffError`) while promotions are switched off. */
export async function assertPromotionsOn(settings?: SettingsLike): Promise<void> {
  if (!(await promotionsSwitchedOn(settings))) throw new PromotionsOffError();
}
