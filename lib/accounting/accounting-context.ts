import { resolveTimeZone } from "@/lib/dates/business-time";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * What every posting needs from the settings: the business timezone that
 * dates a journal (PLAN §3.4) and the one base currency it is kept in
 * (D-E15). Read once per request (`getSettingsLean` is request-memoized),
 * or once per call outside one.
 */
export interface AccountingContext {
  timezone: string;
  currency: string;
}

export function accountingContextOf(settings: { general?: Partial<Pick<ISettingsData["general"], "timezone" | "defaultCurrency">> | null }): AccountingContext {
  return {
    timezone: resolveTimeZone(settings.general?.timezone),
    currency: String(settings.general?.defaultCurrency || "USD").toUpperCase(),
  };
}

export async function accountingContext(): Promise<AccountingContext> {
  return accountingContextOf(await getSettingsLean());
}
