import "server-only";

import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { locationNames, readStockProducts } from "@/lib/inventory/stock-db";
import { notifyOutOfStock, notifyOversold } from "@/lib/notifications/instant-events";
import { db } from "@/lib/pg/client";
import { normalizeNotificationSettings } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { AppliedStockLine } from "@/lib/inventory/stock-types";

/**
 * What follows a committed stock movement (main-app's `runStockMovementAftermath`,
 * re-homed on the ledger): the oversold alert for units that left a branch
 * that did not have them, and (N1, off unless Settings → Notifications
 * switches it on) the out-of-stock alert for an item a movement took from
 * something to nothing; each once per item per branch per day.
 *
 * Best-effort, like the same step in main-app: the movement already happened,
 * and an alert failing must never be reported as the movement failing.
 *
 * Low stock is not announced here, sale by sale: N1's daily digest per
 * branch (lib/notifications/scheduled-events.ts `lowStockDigest`) lists every
 * item at or below its reorder point, the same rule as the low-stock list.
 */

/**
 * The day an alert counts as "once a day" in: the business's own calendar
 * (Settings → General → time zone), not UTC's (G13) — in Dhaka a UTC day
 * turns over at 6 in the morning, so a sale at 7 and one at 5 were two days.
 */
function dayStamp(timeZone: string, date = new Date()): string {
  return businessDay(date, timeZone);
}

/** A line that took its level from above zero to zero or below. */
function ranOut(line: AppliedStockLine): boolean {
  return line.qty < 0 && line.qtyAfter - line.qty > 0 && line.qtyAfter <= 0;
}

async function outOfStockWanted(): Promise<boolean> {
  const channels = normalizeNotificationSettings((await getSettingsLean()).notifications).events.outOfStock;
  return channels.inApp || channels.email || channels.sms;
}

export async function runStockAftermath(lines: readonly AppliedStockLine[]): Promise<void> {
  try {
    const oversold = lines.filter((line) => line.qty < 0 && line.oversold);
    const emptied = lines.some(ranOut) && (await outOfStockWanted()) ? lines.filter(ranOut) : [];
    const touched = [...oversold, ...emptied];
    if (touched.length === 0) return;

    const [productById, locationName, settings] = await Promise.all([
      readStockProducts(db, { ids: touched.map((line) => line.productId) }),
      locationNames(touched.map((line) => line.locationId)),
      getSettingsLean(),
    ]);
    const day = dayStamp(resolveTimeZone(settings.general?.timezone));
    const describe = (line: AppliedStockLine) => {
      const product = productById.get(line.productId);
      if (!product) return null;
      const variant = line.variantId ? product.variants.find((entry) => entry._id === line.variantId) : undefined;
      return {
        itemName: variant ? `${product.name} / ${variant.name}` : product.name,
        locationId: line.locationId,
        locationName: locationName.get(line.locationId) ?? "",
        onHand: line.qtyAfter,
        productId: line.productId,
        variantId: line.variantId,
        day,
      };
    };

    for (const line of oversold) {
      const subject = describe(line);
      if (subject) await notifyOversold(subject);
    }
    for (const line of emptied) {
      const subject = describe(line);
      if (subject) await notifyOutOfStock(subject);
    }
  } catch (error) {
    console.error("Failed to run the aftermath of a stock movement:", error);
  }
}
