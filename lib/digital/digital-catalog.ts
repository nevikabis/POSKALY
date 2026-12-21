import { and, inArray, isNotNull, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { digitalItems } from "@/lib/pg/schema";
import { regionWarns, type DigitalRegion } from "@/lib/pg/vocab/digital/regions";
import { reviewOn } from "./review-rules";

/**
 * BT T3 Digital Goods (D-773): what the till must know of a digital item before it goes into the cart: where it works (the till
 * warns and asks before adding one that does not work everywhere) and its daily limit per customer (shown in the warning; the
 * server counts). A digital goods shop's only (`digital.review`); an item with neither carries nothing.
 */
export interface DigitalTerms {
  region: Exclude<DigitalRegion, "global"> | null;
  regionNote: string | null;
  dailyLimit: number | null;
}

export async function withDigitalTerms<T extends { _id: string; kind?: string; digitalTerms?: DigitalTerms }>(items: T[]): Promise<T[]> {
  const ids = [...new Set(items.filter((item) => item.kind === "digital").map((item) => item._id))];
  if (ids.length === 0) return items;
  const rows = await getDb()
    .select({ productId: digitalItems.productId, region: digitalItems.region, regionNote: digitalItems.regionNote, dailyLimit: digitalItems.dailyLimit })
    .from(digitalItems)
    .where(and(inArray(digitalItems.productId, ids), or(isNotNull(digitalItems.region), isNotNull(digitalItems.dailyLimit))));
  const terms = rows.filter((row) => regionWarns(row.region) || row.dailyLimit !== null);
  if (terms.length === 0 || !(await reviewOn())) return items;
  return items.map((item) => {
    const row = terms.find((entry) => entry.productId === item._id);
    return row ? { ...item, digitalTerms: { region: regionWarns(row.region) ? row.region : null, regionNote: regionWarns(row.region) ? row.regionNote : null, dailyLimit: row.dailyLimit } } : item;
  });
}
