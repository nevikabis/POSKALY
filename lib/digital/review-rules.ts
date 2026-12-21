import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { digitalReviewRules, sales, type HoldReason } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { AuthorizationError, ValidationError } from "../api/errors";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import type { SaleRecord } from "../sales/sale-record";
import { auditDigital, type DigitalActor } from "./digital-actor";
import { DIGITAL_REVIEW_FEATURE, reviewHoldReasons } from "./digital-rules";

/**
 * BT T2 Digital Goods (D-772): the shop's review rule and the sale's hold decision.
 *
 * A digital goods shop (the type-only feature `digital.review`, F1: `industries: ["digital_goods"]`) can hold a sale's codes,
 * links and credits back until someone with `digital.approve` looks at it: when its digital lines come to more than an amount,
 * or when it is a named customer's first sale. The decision is taken in the sale's own transaction (`makeFulfilments`), before
 * any code is printed on the receipt, so no delivery channel (receipt, SMS, email, the link, the worker) ever sees it early. A
 * shop of any other type (gift cards ride on `digital.goods`) is never held, whatever row it has.
 */

export interface ReviewRules {
  /** The digital lines' amount (after discounts, before tax) over which a sale is held; null: no amount rule. */
  holdOver: number | null;
  holdFirstOrder: boolean;
  updatedAt: string | null;
}

export const NO_REVIEW: ReviewRules = { holdOver: null, holdFirstOrder: false, updatedAt: null };

/** The largest amount the rule takes (the money column's whole part). */
export const MAX_HOLD_OVER = 999_999_999_999;

export const reviewOn = (): Promise<boolean> => tenantHasFeature(DIGITAL_REVIEW_FEATURE);

export async function assertReviewOn(): Promise<void> {
  if (!(await reviewOn())) throw new AuthorizationError("Review of digital orders is not part of this plan");
}

export async function readReviewRules(executor: Executor = getDb()): Promise<ReviewRules> {
  const [row] = await executor.select().from(digitalReviewRules).limit(1);
  if (!row) return NO_REVIEW;
  return { holdOver: row.holdOver === null ? null : Number(row.holdOver), holdFirstOrder: row.holdFirstOrder, updatedAt: row.updatedAt.toISOString() };
}

/** Saves the rule whole (one row per business, tenant-first). Needs `digital.manage` (the route) and the type-only feature. */
export async function saveReviewRules(input: { holdOver: number | null; holdFirstOrder: boolean }, actor: DigitalActor, now: Date = new Date()): Promise<ReviewRules> {
  await assertReviewOn();
  const holdOver = input.holdOver === null ? null : Math.round(input.holdOver * 10_000) / 10_000;
  if (holdOver !== null && (!Number.isFinite(holdOver) || holdOver < 0 || holdOver > MAX_HOLD_OVER)) throw new ValidationError({ holdOver: ["Enter an amount of 0 or more"] });
  return withTransaction("digital.review.rules", async (tx) => {
    const before = await readReviewRules(tx);
    // BT port: one shop, one row (unique on `(true)`): update it, or write it the first time.
    const changed = await tx.update(digitalReviewRules).set({ holdOver, holdFirstOrder: input.holdFirstOrder, updatedBy: actor.userId, updatedAt: now }).returning({ id: digitalReviewRules._id });
    if (changed.length === 0) await tx.insert(digitalReviewRules).values({ holdOver, holdFirstOrder: input.holdFirstOrder, updatedBy: actor.userId, updatedAt: now });
    const after = await readReviewRules(tx);
    await auditDigital(actor, "UPDATE", "fulfilment", "review-rules", "Review rule", "Changed the review rule for digital orders", { tx, before: { holdOver: before.holdOver, holdFirstOrder: before.holdFirstOrder }, after: { holdOver: after.holdOver, holdFirstOrder: after.holdFirstOrder } });
    return after;
  });
}

/** The digital lines' amount of a sale: each line's amount less its share of the sale discount (before tax). */
export function digitalAmountOf(lines: ReadonlyArray<Pick<SaleRecord["lines"][number], "kind" | "amount" | "saleDiscount">>): number {
  const total = lines.filter((line) => line.kind === "digital").reduce((sum, line) => sum + (Number(line.amount) || 0) - (Number(line.saleDiscount) || 0), 0);
  return Math.round(total * 10_000) / 10_000;
}

/**
 * Why this sale's digital units wait for review: none when the feature is off or the shop has no rule. Inside the sale's
 * transaction (the sale row is already written, so "an earlier sale" leaves this one out).
 */
export async function holdReasonsOfSale(tx: Executor, sale: Pick<SaleRecord, "_id" | "customerId" | "lines">): Promise<HoldReason[]> {
  if (!(await reviewOn())) return [];
  const rules = await readReviewRules(tx);
  if (rules.holdOver === null && !rules.holdFirstOrder) return [];
  const customerId = sale.customerId ?? null;
  let customerHasEarlierSale = true;
  if (rules.holdFirstOrder && customerId) {
    const [earlier] = await tx.select({ id: sales._id }).from(sales).where(and(eq(sales.customerId, customerId), ne(sales._id, sale._id), ne(sales.status, "voided"))).limit(1);
    customerHasEarlierSale = Boolean(earlier);
  }
  return reviewHoldReasons({ digitalAmount: digitalAmountOf(sale.lines), holdOver: rules.holdOver, holdFirstOrder: rules.holdFirstOrder, customerId, customerHasEarlierSale });
}
