import { and, eq, inArray, max } from "drizzle-orm";
import { customerPackages, memberships, packageRedemptions, type HeldPackageItemJson } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "../api/errors";
import { openUsageSchedule } from "@/lib/port-shims/deferred-revenue";
import { saleLineParts, type SaleLineLike } from "../accounting/postings";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { getSettingsLean } from "../settings/settings-store";
import type { SaleRecord, SaleReturnRecord } from "../sales/sale-record";
import { recordHoldingEvent } from "./holding-store";
import { membershipEndsOn, membershipStart, packageEndsOn, packageLineNote } from "./membership-rules";
import { planOfProduct, readPlan } from "./plan-store";
import { giveBackForLine, usePackageForLine, type RedemptionActor } from "./redemption";

/**
 * CG3 W3-T6 (G8.4, G13.1; D-526, F10, F11): what a sale does to holdings, inside the sale's own transaction (the hooks in
 * sale-hooks.ts call these).
 *
 * - **Selling a plan** (a line whose product is a plan's): makes the customer's holding when the sale completes, one per
 *   line (a plan line is quantity 1). A sale with no customer is refused ("A package needs a customer."). A package copies
 *   the plan's items, its end date and what was paid; its sale line defers its whole net to a `usage` revenue schedule. A
 *   membership copies the plan's benefits, starts today (or at the end of the one the customer holds), and, when the plan
 *   includes items, makes a package for them. A membership's revenue is the product's own time rule (plan-store.ts).
 * - **Using a package** (a line the till marked `packageUse`: the package id): takes the use (redemption.ts). The till sells
 *   the line at 0; the revenue the use recognises is the package's, not the line's.
 * - **A return** of a used line gives the use back; a return of a plan's own line cancels the holding (what is unused is
 *   refunded by the return itself: SV26 "Cancel and refund"). **A void** gives back every use the sale made, and refuses
 *   (like a gift card) a sale that sold a plan already used.
 */

/** A sale line as the hook reads it: the till's `packageUse` mark rides on the line (join note: `sale_lines.package_use`). */
export type MarkedLine = SaleRecord["lines"][number] & { packageUse?: { packageId: string } | null };

export const packageUseOf = (line: MarkedLine): string | null => (line.packageUse?.packageId && /^[0-9a-f]{24}$/i.test(line.packageUse.packageId) ? line.packageUse.packageId.toLowerCase() : null);

export interface SaleEvent {
  sale: SaleRecord;
  tx: Tx;
  now: Date;
  actor: RedemptionActor;
}

async function dayOf(now: Date): Promise<string> {
  return businessDay(now, resolveTimeZone((await getSettingsLean()).general?.timezone));
}

/**
 * Gym & Club fixes (B6): a plan line in a sale with no customer, in plain words that name the kind of plan (never "Validation
 * failed: customer").
 */
export function planNeedsCustomer(kind: "package" | "membership"): ValidationError {
  const message = `Pick the member first: a ${kind} is sold to a person.`;
  const error = new ValidationError({ customer: [message] });
  error.message = message;
  return error;
}

/** Makes the holdings the sale's plan lines sell and takes the uses its marked lines use. */
export async function applyPlansOfSale({ sale, tx, now, actor }: SaleEvent): Promise<{ sold: number; used: number }> {
  const today = await dayOf(now);
  let sold = 0;
  let used = 0;
  for (const line of sale.lines as MarkedLine[]) {
    if (!line.productId) continue;
    const plan = line.kind === "service" ? await planOfProduct(line.productId, tx) : null;
    if (plan) {
      if (!sale.customerId) throw planNeedsCustomer(plan.kind);
      if (line.qty !== 1) throw new ValidationError({ qty: ["Sell one plan on each line"] });
      const net = saleLineParts(line as unknown as SaleLineLike, line.qty, sale.currency).net;
      await sellPlanLine({ sale, tx, now, actor }, line, plan, net, today);
      sold += 1;
    }
    const packageId = packageUseOf(line);
    if (packageId) {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- a server function named use*, not a React hook
      await usePackageForLine({ tx, packageId, customerId: sale.customerId ?? null, productId: line.productId, variantId: line.variantId ?? null, uses: Math.round(line.qty), saleId: sale._id, saleLineId: line._id, saleNumber: sale.number, actor, today, currency: sale.currency });
      used += 1;
    }
  }
  return { sold, used };
}

async function sellPlanLine(event: SaleEvent, line: MarkedLine, plan: { kind: "package" | "membership"; id: string }, net: number, today: string): Promise<void> {
  const { sale, tx, now, actor } = event;
  const view = await readPlan(plan.id, tx);
  const customerId = sale.customerId!;
  if (plan.kind === "package") {
    const items: HeldPackageItemJson[] = view.items.map((item) => ({ productId: item.productId, variantId: item.variantId, name: item.name, uses: item.uses, used: 0 }));
    const scheduleId = await openUsageSchedule(tx, {
      saleId: sale._id,
      saleLineId: line._id,
      saleNumber: sale.number,
      productId: line.productId,
      productName: line.name,
      customerId,
      locationId: sale.locationId,
      qty: line.qty,
      amount: net,
      soldAt: sale.soldAt ? new Date(sale.soldAt) : now,
      saleDay: today,
    });
    const [held] = await tx
      .insert(customerPackages)
      .values({
        packagePlanId: plan.id,
        name: view.name,
        customerId,
        saleId: sale._id,
        saleLineId: line._id,
        saleNumber: sale.number,
        locationId: sale.locationId,
        value: net,
        totalUses: items.reduce((sum, item) => sum + item.uses, 0),
        items,
        startsOn: today,
        endsOn: packageEndsOn(today, view.validMonths, view.validDays),
        scheduleId,
      })
      .onConflictDoNothing()
      .returning({ id: customerPackages._id, endsOn: customerPackages.endsOn });
    if (held) {
      await recordHoldingEvent(tx, { holdingKind: "package", holdingId: held.id, customerId, kind: "bought", summary: `Bought ${view.name} · ${packageLineNote(items.reduce((sum, item) => sum + item.uses, 0), held.endsOn ?? null, (day) => day)} · ${sale.number}`, actor });
    }
    return;
  }
  const [latest] = await tx
    .select({ endsOn: max(memberships.endsOn) })
    .from(memberships)
    .where(and(eq(memberships.customerId, customerId), eq(memberships.planId, plan.id), inArray(memberships.status, ["active", "paused"])));
  const startsOn = membershipStart(today, latest?.endsOn ?? null);
  const endsOn = membershipEndsOn(startsOn, view.lengthMonths ?? 1);
  const [member] = await tx
    .insert(memberships)
    .values({
      planId: plan.id,
      planName: view.name,
      customerId,
      saleId: sale._id,
      saleLineId: line._id,
      saleNumber: sale.number,
      locationId: sale.locationId,
      value: net,
      startsOn,
      endsOn,
      benefits: {
        benefitKind: view.benefitKind ?? "none",
        priceListId: view.priceListId,
        discountPercent: view.discountPercent,
        discountScope: view.discountScope,
        discountCategoryIds: view.discountCategoryIds,
        pointsMultiplier: view.pointsMultiplier,
      },
    })
    .onConflictDoNothing()
    .returning({ id: memberships._id });
  if (!member) return;
  await recordHoldingEvent(tx, { holdingKind: "membership", holdingId: member.id, customerId, kind: "bought", summary: `Bought ${view.name} · ${startsOn} to ${endsOn} · ${sale.number}`, actor });
  if (view.items.length > 0) {
    const items: HeldPackageItemJson[] = view.items.map((item) => ({ productId: item.productId, variantId: item.variantId, name: item.name, uses: item.uses, used: 0 }));
    await tx
      .insert(customerPackages)
      .values({
        membershipId: member.id,
        name: `${view.name} · included`,
        customerId,
        saleId: sale._id,
        saleLineId: line._id,
        saleNumber: sale.number,
        locationId: sale.locationId,
        value: 0,
        totalUses: items.reduce((sum, item) => sum + item.uses, 0),
        items,
        startsOn,
        endsOn,
      })
      .onConflictDoNothing();
  }
}

/** A return: gives back the uses of its used lines, and cancels the holding a returned plan line sold. */
export async function applyReturnOfSale({ sale, saleReturn, tx, now, actor }: SaleEvent & { saleReturn: SaleReturnRecord }): Promise<void> {
  const today = await dayOf(now);
  for (const line of saleReturn.lines) {
    if (!line.saleLineId || !(line.qty > 0)) continue;
    const back = await giveBackForLine({ tx, saleLineId: line.saleLineId, qty: line.qty, actor, today, currency: sale.currency });
    if (back) continue;
    const original = sale.lines.find((entry) => entry._id === line.saleLineId);
    if (!original || original.returnedQty + line.qty < original.qty - 1e-9) continue;
    // The plan's own line came back whole: the holding ends; what is unused is what the return refunds.
    const now2 = new Date();
    await tx.update(customerPackages).set({ status: "cancelled", updatedAt: now2 }).where(and(eq(customerPackages.saleLineId, line.saleLineId), inArray(customerPackages.status, ["active", "used_up", "expired"])));
    await tx.update(memberships).set({ status: "cancelled", pausedAt: null, updatedAt: now2 }).where(and(eq(memberships.saleLineId, line.saleLineId), inArray(memberships.status, ["active", "paused", "expired"])));
  }
}

/** A void: gives back every use the sale made; refuses when a plan it sold has been used (a package with uses taken). */
export async function applyVoidOfSale({ sale, tx, now, actor }: SaleEvent): Promise<void> {
  const today = await dayOf(now);
  const lineIds = sale.lines.map((line) => line._id);
  if (lineIds.length === 0) return;
  const soldPackages = await tx.select({ id: customerPackages._id, name: customerPackages.name, used: customerPackages.usedUses }).from(customerPackages).where(and(eq(customerPackages.saleId, sale._id), inArray(customerPackages.saleLineId, lineIds)));
  const spent = soldPackages.find((held) => held.used > 0);
  if (spent) throw new ConflictError(`${spent.name} has been used: it cannot be voided`, { membershipRefusal: "plan_used" });
  const uses = await tx.select({ saleLineId: packageRedemptions.saleLineId }).from(packageRedemptions).where(and(eq(packageRedemptions.saleId, sale._id), eq(packageRedemptions.kind, "use")));
  for (const use of uses) {
    if (use.saleLineId) await giveBackForLine({ tx, saleLineId: use.saleLineId, qty: Number.MAX_SAFE_INTEGER, actor, today, currency: sale.currency });
  }
  const now2 = new Date();
  await tx.update(customerPackages).set({ status: "cancelled", updatedAt: now2 }).where(eq(customerPackages.saleId, sale._id));
  await tx.update(memberships).set({ status: "cancelled", pausedAt: null, updatedAt: now2 }).where(eq(memberships.saleId, sale._id));
}

/**
 * BT port wave 6: Posify keeps no `package_use` column on the sale line. The till's mark rides on the request (`input`,
 * lib/sales/sale-schemas.ts `packageUse`) and is matched to its sale line here: each cart line, in order, takes the first
 * unclaimed sale line of the same item and quantity.
 */
export function markPackageUses(sale: SaleRecord, input: unknown): SaleRecord {
  type InputLine = { productId?: string; variantId?: string | null; qty?: number; packageUse?: { packageId: string } | null };
  const lines = (input as { lines?: InputLine[] } | undefined)?.lines ?? [];
  if (!lines.some((line) => line.packageUse?.packageId)) return sale;
  const claimed = new Set<string>();
  const marks = new Map<string, { packageId: string }>();
  for (const line of lines) {
    const hit = sale.lines.find(
      (row) => !claimed.has(row._id) && row.productId === line.productId && (row.variantId ?? null) === (line.variantId ?? null) && Number(row.qty) === Number(line.qty),
    );
    if (!hit) continue;
    claimed.add(hit._id);
    if (line.packageUse?.packageId) marks.set(hit._id, line.packageUse);
  }
  return { ...sale, lines: sale.lines.map((row) => (marks.has(row._id) ? { ...row, packageUse: marks.get(row._id) } : row)) } as SaleRecord;
}
