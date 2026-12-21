import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import { devicesOn, imeiSlotsOf } from "./device-profiles";

/**
 * BT T1 Electronics (D-769): what the till and the receiving screens need to know of an item's units: it is sold and
 * received unit by unit by serial (`trackSerials`, any shop's), and, in an electronics shop, how many IMEIs each unit
 * carries (`imeiSlots`: the IMEI 1 / IMEI 2 fields and their check). One read of the listed ids; nothing for a list without
 * a serial item.
 */
export async function withDevices<T extends { _id: string; trackSerials?: boolean; imeiSlots?: 1 | 2 }>(items: T[]): Promise<T[]> {
  if (items.length === 0) return items;
  const ids = [...new Set(items.map((item) => item._id))];
  const tracked = new Set(
    (await db.select({ id: products._id }).from(products).where(and(inArray(products._id, ids), eq(products.trackSerials, true)))).map((row) => String(row.id)),
  );
  if (tracked.size === 0) return items;
  const slots = (await devicesOn()) ? await imeiSlotsOf(db, [...tracked]) : new Map<string, 1 | 2>();
  return items.map((item) => {
    if (!tracked.has(item._id)) return item;
    const imei = slots.get(item._id);
    return { ...item, trackSerials: true, ...(imei ? { imeiSlots: imei } : {}) };
  });
}

/** The same for rows keyed by `productId` (receiving's purchasable items, an order's lines). */
export async function serialFactsOf(productIds: readonly string[]): Promise<Map<string, { trackSerials: true; imeiSlots?: 1 | 2 }>> {
  const facts = await withDevices([...new Set(productIds)].map((id) => ({ _id: id }) as { _id: string; trackSerials?: boolean; imeiSlots?: 1 | 2 }));
  return new Map(facts.filter((fact) => fact.trackSerials).map((fact) => [fact._id, { trackSerials: true as const, ...(fact.imeiSlots ? { imeiSlots: fact.imeiSlots } : {}) }]));
}
