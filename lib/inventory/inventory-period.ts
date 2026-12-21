import "server-only";

import { accountingContextOf } from "@/lib/accounting/accounting-context";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { businessDay, dayEnd, dayStart } from "@/lib/dates/business-time";
import type { DateWindow } from "@/lib/inventory/stock-db";
import { getSettingsLean } from "@/lib/settings/settings-store";

/** The business's timezone, from its settings. */
async function timezoneNow(): Promise<string> {
  return accountingContextOf(await getSettingsLean()).timezone;
}

/**
 * The period an inventory list's `date` filter stands for (G9): the period
 * picker's value (lib/dates/date-filter.ts) — a named period counted on the
 * business's own calendar, or two days as picked — as the instants from the
 * first moment of its first day to the start of the day after its last. No
 * value, "all" or a hand-edited one: no window, the whole list. The same rule
 * as the sales and returns lists.
 */
export async function inventoryDateWindow(value: string | undefined, now = new Date()): Promise<DateWindow | null> {
  if (!value || value === "all") return null;
  const timezone = await timezoneNow();
  const days = businessDaysOf(value, now, timezone);
  if (!days) return null;
  return { from: dayStart(days.from, timezone), to: new Date(dayEnd(days.to, timezone).getTime() + 1) };
}

/** Today on the business's calendar: the last day a period picker offers. */
export async function inventoryToday(now = new Date()): Promise<string> {
  return businessDay(now, await timezoneNow());
}
