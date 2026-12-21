import "server-only";

import { ApiError } from "@/lib/api/errors";
import { quotationsSwitchedOn } from "@/lib/settings/sections/quotations";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Settings → Quotations (docs/QUOTATION_PLAN.md P15): the one switch, off for
 * a new business. Off, every quotation route answers 404 as if there were no
 * such thing (`assertQuotationsOn`), the menu and the till's button are
 * hidden, and a sale carrying a quotation is refused. Quotations already made
 * are kept for when it is on again.
 */

export const QUOTATIONS_OFF_MESSAGE = "Quotations are switched off in Settings → Quotations";

/** A quotation action while quotations are switched off: 404 `QUOTATIONS_OFF`. */
export class QuotationsOffError extends ApiError {
  constructor() {
    super(QUOTATIONS_OFF_MESSAGE, 404, "QUOTATIONS_OFF");
    this.name = "QuotationsOffError";
  }
}

type SettingsLike = { quotations?: unknown };

/** Whether quotations are switched on, from the given settings or the request's read. */
export async function quotationsOn(settings?: SettingsLike): Promise<boolean> {
  return quotationsSwitchedOn((settings ?? (await getSettingsLean())).quotations);
}

/** Refuses (`QuotationsOffError`, 404) while quotations are switched off. */
export async function assertQuotationsOn(settings?: SettingsLike): Promise<void> {
  if (!(await quotationsOn(settings))) throw new QuotationsOffError();
}
