import type { CouponEligibility } from "@/lib/marketing/marketing-values";

/**
 * A coupon in words for the Coupons page (docs/CRM_PLAN.md §4.10): what it
 * takes off and who may use it. Client-safe; the words come from
 * `marketing.coupons.*` through the caller's translator.
 */

export type CouponText = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** What the page knows to name eligibility with. */
export interface CouponOptions {
  loyaltyEnabled: boolean;
  tiers: string[];
  groups: { id: string; name: string }[];
  segments: { id: string; name: string }[];
}

/** The figure a coupon takes off: "10%", "10% (at most ৳500)", "৳50". */
export function describeCouponValue(
  coupon: { type: "percent" | "amount"; value: number; maxDiscount: number | null },
  t: CouponText,
  money: (amount: number) => string,
): string {
  if (coupon.type === "amount") return t("marketing.coupons.value.amount", "{amount} off", { amount: money(coupon.value) });
  return coupon.maxDiscount !== null
    ? t("marketing.coupons.value.percentAtMost", "{percent}% off, at most {amount}", { percent: coupon.value, amount: money(coupon.maxDiscount) })
    : t("marketing.coupons.value.percent", "{percent}% off", { percent: coupon.value });
}

/** Who may use it, in a few words. */
export function describeEligibility(eligibility: CouponEligibility, t: CouponText, options: CouponOptions): string {
  if ("everyone" in eligibility) return t("marketing.coupons.who.everyone", "Everyone");
  if ("tiers" in eligibility) return t("marketing.coupons.who.tiers", "Tier: {names}", { names: eligibility.tiers.join(", ") });
  if ("groups" in eligibility) {
    const names = eligibility.groups.map((id) => options.groups.find((group) => group.id === id)?.name ?? t("marketing.coupons.who.gone", "(deleted)"));
    return t("marketing.coupons.who.groups", "Group: {names}", { names: names.join(", ") });
  }
  if ("segmentId" in eligibility) {
    const name = options.segments.find((segment) => segment.id === eligibility.segmentId)?.name ?? t("marketing.coupons.who.gone", "(deleted)");
    return t("marketing.coupons.who.segment", "Segment: {name}", { name });
  }
  return t("marketing.coupons.who.campaign", "Customers a campaign went to");
}

/** A calendar day ("YYYY-MM-DD") in the viewer's timezone → the instant it starts. */
export function dayStartIso(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!).toISOString();
}

/** The last day a coupon may be used → the instant it ends (the next day's start: `endsAt` is when it is over). */
export function dayEndIso(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date! + 1).toISOString();
}

function localDay(instant: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`;
}

/** A start instant → its day in the viewer's timezone ("" for none). */
export function startDayOf(iso: string | null): string {
  return iso ? localDay(new Date(iso)) : "";
}

/** An end instant → the last day it may be used ("" for none). */
export function lastDayOf(iso: string | null): string {
  return iso ? localDay(new Date(new Date(iso).getTime() - 1)) : "";
}

/** Letters and digits nobody misreads (as gift card codes leave out 0/O, 1/I/L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A shared code to start from: eight letters and digits. */
export function suggestCouponCode(random: () => number = Math.random): string {
  let code = "";
  for (let index = 0; index < 8; index += 1) code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)];
  return code;
}
