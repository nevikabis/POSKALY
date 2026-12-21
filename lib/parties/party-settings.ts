import "server-only";

import { getSettingsLean } from "@/lib/settings/settings-store";
import { phoneCountry } from "@/lib/parties/contact";

/**
 * What the business's settings say about a customer's or a supplier's
 * details, read once per request.
 *
 * `defaultCountry` reads a number typed the national way ("01711-223344"):
 * Settings → SMS's default country when set, else the country of the
 * business's own phone (Settings → General), which a shop types once at
 * install. Without either a number has to be typed with its country code.
 */
export interface PartyDefaults {
  defaultCountry: string | null;
  currency: string;
}

/**
 * The two sections this reads, by shape (lib/settings/settings-store.ts).
 */
export interface PartySettingsSource {
  general?: { storePhone?: string | null; defaultCurrency?: string | null } | null;
  sms?: unknown;
}

export function partyDefaultsFrom(settings: PartySettingsSource | null | undefined): PartyDefaults {
  const smsCountry = (settings?.sms as { defaultCountry?: string } | undefined)?.defaultCountry;
  const storePhone = settings?.general?.storePhone;
  return {
    defaultCountry:
      (typeof smsCountry === "string" && /^[A-Z]{2}$/.test(smsCountry) ? smsCountry : null) ??
      phoneCountry(storePhone?.trim()),
    currency: String(settings?.general?.defaultCurrency || "USD").toUpperCase(),
  };
}

export async function readPartyDefaults(): Promise<PartyDefaults> {
  return partyDefaultsFrom(await getSettingsLean());
}
