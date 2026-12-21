import type { HeldPackageItemJson, MemberBenefitsJson, MembershipStatus, PackageStatus } from "@/lib/pg/vocab/sales/memberships";
import { addDays } from "../dates/business-time";
import { addMonthsToDay, daysBetween } from "../accounting/deferred-revenue-schedule";
import { quantizeToCurrency } from "../intl/money";

/**
 * CG3 W3-T6 (G8.4, G13.1; D-526): the pure rules of memberships and packages, shared by the sale hook, the stores, the
 * till's sheet and the tests. No database, no clock (every function takes the day it needs).
 *
 * - **Dates.** A package expires `n` months after the day it was bought (same day n months on, clamped to the month's
 *   end); a membership's period is the day it starts to the day before the same day `n` months on (the same term the time
 *   revenue schedule uses). Buying a membership again starts it at the old end date, or today when it has lapsed.
 * - **Revenue by use.** A package's price is recognised use by use, cut from the running total
 *   (`q(price x used / total) - q(price x used before / total)`), so the uses add up to the price exactly and the last use
 *   takes the remainder.
 * - **Which package a line uses.** The holder's active packages that cover the item and have a use left; the one ending
 *   first (one that never ends comes last), then the earliest bought.
 */

/** A holding that ends within this many days is "ending soon" (SV24 Ending soon, `HOLDING_STATES.ending_soon`). */
export const ENDING_SOON_DAYS = 14;
/** The Ending soon tab's window. */
export const ENDING_TAB_DAYS = 30;

export type HoldingState = "active" | "ending_soon" | "paused" | "used_up" | "expired" | "cancelled";

/** The state the screens show: the stored status, with "ending soon" worked out from the end date. */
export function holdingState(status: MembershipStatus | PackageStatus, endsOn: string | null, today: string): HoldingState {
  if (status === "active") return endsOn && daysLeft(endsOn, today) <= ENDING_SOON_DAYS ? "ending_soon" : "active";
  return status;
}

/** Days from `today` to `endsOn`, the end day included (the last day is 1; past it, 0 or less). */
export function daysLeft(endsOn: string, today: string): number {
  return endsOn >= today ? daysBetween(today, endsOn) : -daysBetween(endsOn, today) + 2;
}

/** A package's last day when bought on `start`; null: never expires. */
export function packageEndsOn(start: string, validMonths: number | null, validDays: number | null = null): string | null {
  // Gym & Club fixes (C13): a package lasting days ends on its last day (a day pass of 1 day ends the day it was bought).
  if (validDays) return addDays(start, validDays - 1);
  return validMonths ? addMonthsToDay(start, validMonths) : null;
}

/** A membership's last day when it starts on `start` and lasts `months`. */
export function membershipEndsOn(start: string, months: number): string {
  return addDays(addMonthsToDay(start, months), -1);
}

/** Where a membership bought on `today` starts: the old end date while the customer holds one, else today. */
export function membershipStart(today: string, latestEnd: string | null): string {
  return latestEnd && latestEnd > today ? latestEnd : today;
}

/** `days` more days on an end date. */
export function extendedEnd(endsOn: string, days: number): string {
  return addDays(endsOn, days);
}

/** What a package has recognised after `used` of `total` uses: cut from the running total. */
export function recognisedAfter(value: number, total: number, used: number, currency: string): number {
  if (!(total > 0) || used <= 0) return 0;
  if (used >= total) return quantizeToCurrency(value, currency);
  return quantizeToCurrency((value * used) / total, currency);
}

/** The revenue `uses` more uses recognise, from `usedBefore` used: the difference of two running totals. */
export function useRevenue(value: number, total: number, usedBefore: number, uses: number, currency: string): number {
  const after = recognisedAfter(value, total, Math.min(total, usedBefore + uses), currency);
  const before = recognisedAfter(value, total, usedBefore, currency);
  return quantizeToCurrency(after - before, currency);
}

/** What a give-back of the last `uses` takes back (the same cut, run backwards). */
export function giveBackRevenue(value: number, total: number, usedBefore: number, uses: number, currency: string): number {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a server function named use*, not a React hook
  return useRevenue(value, total, Math.max(0, usedBefore - uses), Math.min(uses, usedBefore), currency);
}

/** "Br 400.00 a visit · saves 20% on Br 500.00": one use's price, and the saving against buying each at its full price. */
export function visitPrice(value: number, totalUses: number, currency: string): number {
  return totalUses > 0 ? quantizeToCurrency(value / totalUses, currency) : 0;
}

export function savingPercent(fullPrice: number, value: number): number {
  if (!(fullPrice > 0) || value >= fullPrice) return 0;
  return Math.round(((fullPrice - value) / fullPrice) * 1000) / 10;
}

export interface CoverItem {
  productId: string;
  variantId: string | null;
}

/** Whether a held item covers a sold one: the product, and its variant unless the plan names the product alone. */
export function itemCovers(held: Pick<HeldPackageItemJson, "productId" | "variantId">, sold: CoverItem): boolean {
  return held.productId === sold.productId && (held.variantId === null || held.variantId === sold.variantId);
}

export interface HeldPackageLike {
  id: string;
  status: PackageStatus;
  startsOn: string;
  endsOn: string | null;
  items: readonly HeldPackageItemJson[];
}

/** The index of the item a sold line would use in a package, or -1: it covers, and has a use left. */
export function coveringItemIndex(held: HeldPackageLike, sold: CoverItem, uses: number, today: string): number {
  if (held.status !== "active" || held.startsOn > today || (held.endsOn !== null && held.endsOn < today)) return -1;
  return held.items.findIndex((item) => itemCovers(item, sold) && item.uses - item.used >= uses);
}

/** The package a sold line uses: it covers, has a use left, and ends first (never-ending last), then bought first. */
export function pickPackage<T extends HeldPackageLike>(packages: readonly T[], sold: CoverItem, uses: number, today: string): T | null {
  const candidates = packages.filter((held) => coveringItemIndex(held, sold, uses, today) >= 0);
  candidates.sort((a, b) => (a.endsOn ?? "9999-12-31").localeCompare(b.endsOn ?? "9999-12-31") || a.startsOn.localeCompare(b.startsOn) || a.id.localeCompare(b.id));
  return candidates[0] ?? null;
}

/** Items after `uses` more uses of item `index` (a give-back passes a negative number). */
export function itemsAfter(items: readonly HeldPackageItemJson[], index: number, uses: number): HeldPackageItemJson[] {
  return items.map((item, at) => (at === index ? { ...item, used: Math.max(0, Math.min(item.uses, item.used + uses)) } : item));
}

export const totalUsed = (items: readonly HeldPackageItemJson[]) => items.reduce((sum, item) => sum + item.used, 0);
export const totalUses = (items: readonly HeldPackageItemJson[]) => items.reduce((sum, item) => sum + item.uses, 0);

/** The package's status after a change in its uses: used up when none is left, active again after a give-back. */
export function packageStatusAfter(current: PackageStatus, endsOn: string | null, items: readonly HeldPackageItemJson[], today: string): PackageStatus {
  if (current === "cancelled" || current === "expired") return current;
  if (totalUsed(items) >= totalUses(items)) return "used_up";
  return endsOn !== null && endsOn < today ? "expired" : "active";
}

/** The percent off a member's benefit gives a line: zero when the benefit is not a discount or the line is out of scope. */
export function memberDiscountPercent(benefits: MemberBenefitsJson, line: { kind: string; categoryId: string | null }): number {
  if (benefits.benefitKind !== "discount" || !benefits.discountPercent) return 0;
  if (benefits.discountScope === "services" && line.kind !== "service") return 0;
  if (benefits.discountScope === "categories" && !(line.categoryId && benefits.discountCategoryIds.includes(line.categoryId))) return 0;
  return benefits.discountPercent;
}

/** The best member benefit among several held (a bigger discount, then a bigger points multiple). */
export function bestBenefit(all: readonly MemberBenefitsJson[]): MemberBenefitsJson | null {
  if (all.length === 0) return null;
  return [...all].sort((a, b) => (b.discountPercent ?? 0) - (a.discountPercent ?? 0) || b.pointsMultiplier - a.pointsMultiplier)[0] ?? null;
}

/** The line a sold package prints under its name: "10 visits · until 2 Jun 2027" (the day worded by the caller). */
export function packageLineNote(totalUsesCount: number, endsOn: string | null, day: (iso: string) => string): string {
  const visits = `${totalUsesCount} ${totalUsesCount === 1 ? "visit" : "visits"}`;
  return endsOn ? `${visits} · until ${day(endsOn)}` : visits;
}
