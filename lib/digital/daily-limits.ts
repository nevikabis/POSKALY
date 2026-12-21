import { and, count, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, digitalDailyTallies, digitalItems, fulfilments, type HoldReason } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { ValidationError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { getSettingsLean } from "../settings/settings-store";
import { liveBlockOf } from "./customer-blocks";
import { blockedText, dailyLimitText, digitalUnitsOf, overDailyLimit } from "./digital-rules";
import { reviewOn } from "./review-rules";

/**
 * BT T3 Digital Goods (D-773): the daily limit per customer and the customer block, at the sale.
 *
 * A digital item may say how many units one customer buys in a business day (`digital_items.daily_limit`, the shop's clock).
 * The day's units are the customer's fulfilments of that item on that day (`fulfilments.sold_on`) that were not rejected or
 * given back (a refund returns its place); held units count, they are still sold.
 *
 * - **Before the sale** (`checkDigitalLimitsBeforeSale`, the sale hook's `validateSaleInput`, online only): a blocked customer,
 *   or a line that would take the day over the limit, refuses the sale with the reason, before anything is written and before
 *   money is taken. A walk-in sale (no customer) has no day to count: one sale may not exceed the limit.
 * - **In the sale's transaction** (`limitHoldReasonsOfSale`, from `makeFulfilments`): the count again, after writing the day's
 *   row in `digital_daily_tallies`, so two sales for the same customer and item at once cannot both pass (REPEATABLE READ: the
 *   later one runs again and counts the first). Online, a sale that lost that race is refused as above. An **offline sale**
 *   coming back has been paid already: it is not refused but its digital units are held for review (`daily_limit`, `blocked`).
 *
 * All of it only while the type-only feature `digital.review` is on: a shop of another type sells gift cards as before.
 */

export interface LimitLine {
  productId: string;
  kind: string;
  name: string;
  qty: number;
  lineKind?: string | null;
}

interface Need {
  productId: string;
  name: string;
  limit: number;
  units: number;
}

/** The digital lines whose item has a daily limit, summed per item (a unit count, as fulfilment makes them). */
async function limitedNeeds(executor: Executor, lines: ReadonlyArray<LimitLine>): Promise<Need[]> {
  const digital = lines.filter((line) => line.kind === "digital" && line.productId && line.lineKind !== "custom");
  if (digital.length === 0) return [];
  const items = await executor
    .select({ productId: digitalItems.productId, dailyLimit: digitalItems.dailyLimit })
    .from(digitalItems)
    .where(and(inArray(digitalItems.productId, [...new Set(digital.map((line) => line.productId))]), isNotNull(digitalItems.dailyLimit)));
  const needs = new Map<string, Need>();
  for (const line of digital) {
    const item = items.find((entry) => entry.productId === line.productId);
    if (!item?.dailyLimit) continue;
    const need = needs.get(line.productId) ?? { productId: line.productId, name: line.name, limit: item.dailyLimit, units: 0 };
    need.units += digitalUnitsOf(line.qty);
    needs.set(line.productId, need);
  }
  // In one order, so two sales of the same items write their day's rows in the same order (no deadlock between them).
  return [...needs.values()].sort((a, b) => a.productId.localeCompare(b.productId));
}

/** The customer's units of each item already bought on that day (not rejected, not given back), leaving one sale out. */
export async function unitsBoughtOn(executor: Executor, customerId: string, productIds: string[], day: string, exceptSaleId?: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (productIds.length === 0) return map;
  const rows = await executor
    .select({ productId: fulfilments.productId, n: count() })
    .from(fulfilments)
    .where(
      and(
        eq(fulfilments.customerId, customerId),
        inArray(fulfilments.productId, productIds),
        eq(fulfilments.soldOn, day),
        isNull(fulfilments.revokedAt),
        ne(fulfilments.status, "rejected"),
        exceptSaleId ? ne(fulfilments.saleId, exceptSaleId) : undefined,
      ),
    )
    .groupBy(fulfilments.productId);
  for (const row of rows) map.set(row.productId, Number(row.n));
  return map;
}

/** The business day of an instant on the shop's clock. */
export async function digitalDayOf(at: Date): Promise<string> {
  const settings = await getSettingsLean();
  return businessDay(at, resolveTimeZone((settings.general as { timezone?: string } | undefined)?.timezone));
}

async function customerNameOf(executor: Executor, customerId: string): Promise<string | null> {
  const [row] = await executor.select({ name: customers.name }).from(customers).where(eq(customers._id, customerId)).limit(1);
  return row?.name ?? null;
}

/**
 * Before the sale (online): refuses a blocked customer's digital lines and a line over its daily limit. Throws
 * `ValidationError` (`customerId` for a block, `lines` for a limit); writes nothing.
 */
export async function checkDigitalLimitsBeforeSale(input: { lines: ReadonlyArray<LimitLine>; customerId: string | null; customerName?: string | null; now: Date }): Promise<void> {
  const digital = input.lines.some((line) => line.kind === "digital" && line.lineKind !== "custom");
  if (!digital || !(await reviewOn())) return;
  const db = getDb();
  const customerName = input.customerId ? input.customerName ?? (await customerNameOf(db, input.customerId)) : null;
  if (input.customerId) {
    const block = await liveBlockOf(input.customerId, db);
    if (block) throw new ValidationError({ customerId: [blockedText(customerName, block.reason)] });
  }
  const needs = await limitedNeeds(db, input.lines);
  if (needs.length === 0) return;
  const already = input.customerId ? await unitsBoughtOn(db, input.customerId, needs.map((need) => need.productId), await digitalDayOf(input.now)) : new Map<string, number>();
  const problems = needs.flatMap((need) => {
    const bought = already.get(need.productId) ?? 0;
    return overDailyLimit({ limit: need.limit, already: bought, adding: need.units }) ? [dailyLimitText({ product: need.name, limit: need.limit, already: bought, customer: input.customerId ? customerName ?? "This customer" : null })] : [];
  });
  if (problems.length > 0) throw new ValidationError({ lines: problems });
}

/**
 * In the sale's transaction, before its fulfilments are written: the block and the limits again, each limited item's day row
 * written first (the turn two sales at once meet on). Online, a sale over them is refused (the whole sale rolls back); an
 * offline replay's units are held instead: the reasons returned.
 */
export async function limitHoldReasonsOfSale(tx: Tx, sale: { _id: string; customerId?: string | null; soldAt: Date; lines: ReadonlyArray<LimitLine> }, options: { offlineReplay: boolean; now: Date }): Promise<{ reasons: HoldReason[]; day: string }> {
  const day = await digitalDayOf(sale.soldAt);
  if (!(await reviewOn())) return { reasons: [], day };
  const reasons: HoldReason[] = [];
  const customerId = sale.customerId ?? null;
  const customerName = customerId ? await customerNameOf(tx, customerId) : null;
  if (customerId) {
    const block = await liveBlockOf(customerId, tx);
    if (block) {
      if (!options.offlineReplay) throw new ValidationError({ customerId: [blockedText(customerName, block.reason)] });
      reasons.push("blocked");
    }
  }
  const needs = await limitedNeeds(tx, sale.lines);
  if (needs.length === 0) return { reasons, day };
  const problems: string[] = [];
  for (const need of needs) {
    let bought = 0;
    if (customerId) {
      await tx
        .insert(digitalDailyTallies)
        .values({ customerId, productId: need.productId, day, units: 0 })
        .onConflictDoUpdate({ target: [digitalDailyTallies.customerId, digitalDailyTallies.productId, digitalDailyTallies.day], set: { updatedAt: options.now } });
      bought = (await unitsBoughtOn(tx, customerId, [need.productId], day, sale._id)).get(need.productId) ?? 0;
      await tx
        .update(digitalDailyTallies)
        .set({ units: bought + need.units, updatedAt: options.now })
        .where(and(eq(digitalDailyTallies.customerId, customerId), eq(digitalDailyTallies.productId, need.productId), eq(digitalDailyTallies.day, day)));
    }
    if (overDailyLimit({ limit: need.limit, already: bought, adding: need.units })) problems.push(dailyLimitText({ product: need.name, limit: need.limit, already: bought, customer: customerId ? customerName ?? "This customer" : null }));
  }
  if (problems.length > 0) {
    if (!options.offlineReplay) throw new ValidationError({ lines: problems });
    reasons.push("daily_limit");
  }
  return { reasons, day };
}
