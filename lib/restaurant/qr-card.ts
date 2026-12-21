import "server-only";

import { hasPermission } from "@/lib/access/permissions";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { normalizeRestaurantSettings, type QrCardSettings } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * rst-t6 (posmic D-817): what the table's printed QR card reads: Settings → Restaurant's `qrCard`, the shop's name and
 * logo, and the ways a guest pays at the table, the shop's own tenders switched on in Settings → Payments (no online
 * payment: the guest pays a member of staff).
 */

/** Tenders a guest can pay with at the table; the rest (store credit, trade-ins, room charge...) are the till's. */
const GUEST_PAY_WAYS = ["cash", "card", "bkash", "nagad", "bank", "gift_card"] as const;

export interface QrCardContext {
  card: QrCardSettings;
  shop: { name: string; logoUrl: string | null; payWays: string[] };
}

export async function qrCardContext(): Promise<QrCardContext> {
  const settings = (await getSettingsLean()) as unknown as Record<string, { [key: string]: unknown } | undefined>;
  const enabled = normalizeTenderSettings(settings.tenders).enabled as readonly string[];
  const general = settings.general ?? {};
  return {
    card: normalizeRestaurantSettings(settings.restaurant).qrCard,
    shop: {
      name: String(general.storeName ?? ""),
      logoUrl: typeof general.logoUrl === "string" && general.logoUrl ? general.logoUrl : null,
      payWays: GUEST_PAY_WAYS.filter((way) => enabled.includes(way)),
    },
  };
}

/** Who may replace a table's code: the floor's manager. */
export const mayRotateQr = (permissions: readonly string[]): boolean => hasPermission(permissions, "restaurant.manage");
