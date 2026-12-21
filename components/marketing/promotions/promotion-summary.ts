import type { PromotionEligibility, PromotionItems, PromotionSchedule, PromotionType } from "@/lib/marketing/marketing-values";

/**
 * An offer in words for the Promotions page (docs/CRM_PLAN.md P38): what it
 * takes off, on what, for whom and when. Client-safe; the words come from
 * `marketing.promotions.*` through the caller's translator.
 */

export type PromotionText = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** What the page knows to name an offer's items, branches and customers with. */
export interface PromotionOptions {
  loyaltyEnabled: boolean;
  tiers: string[];
  groups: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  locations: Array<{ id: string; name: string }>;
}

type Off = { type: "percent" | "amount"; value: number };

function offText(off: Off, t: PromotionText, money: (amount: number) => string): string {
  return off.type === "percent"
    ? t("marketing.promotions.rule.percentOff", "{percent}% off", { percent: off.value })
    : t("marketing.promotions.rule.amountOff", "{amount} off", { amount: money(off.value) });
}

/** The offer's rule: "Buy 2, get 1 free", "3 or more: 10% off each", "1,000 or more: 100 off", "At 90 each". */
export function describePromotionRule(promotion: { type: PromotionType; rules: Record<string, unknown> }, t: PromotionText, money: (amount: number) => string): string {
  const rules = promotion.rules as Record<string, number | Off | undefined>;
  const n = (key: string) => Number(rules[key] ?? 0);
  switch (promotion.type) {
    case "buy_x_get_y":
      return n("percentOff") >= 100 || rules.percentOff === undefined
        ? t("marketing.promotions.rule.buyGetFree", "Buy {buy}, get {get} free", { buy: n("buyQty"), get: n("getQty") })
        : t("marketing.promotions.rule.buyGetPercent", "Buy {buy}, get {get} at {percent}% off", { buy: n("buyQty"), get: n("getQty"), percent: n("percentOff") });
    case "quantity":
      return t("marketing.promotions.rule.quantity", "{count} or more: {off} each", { count: n("minQty"), off: offText(rules.off as Off, t, money) });
    case "spend":
      return t("marketing.promotions.rule.spend", "Items come to {amount} or more: {off}", { amount: money(n("minSpend")), off: offText(rules.off as Off, t, money) });
    case "price":
      return rules.price !== undefined
        ? t("marketing.promotions.rule.price", "At {price} each", { price: money(n("price")) })
        : t("marketing.promotions.rule.percentOff", "{percent}% off", { percent: n("percentOff") });
  }
}

/** The type's own name. */
export function promotionTypeLabel(type: PromotionType, t: PromotionText): string {
  return {
    buy_x_get_y: t("marketing.promotions.types.buy_x_get_y", "Buy X get Y"),
    quantity: t("marketing.promotions.types.quantity", "Buy more, pay less"),
    spend: t("marketing.promotions.types.spend", "Spend and save"),
    price: t("marketing.promotions.types.price", "Sale price for some dates"),
  }[type];
}

function namesOf(ids: string[] | undefined, choices: Array<{ id: string; name: string }>, t: PromotionText): string[] {
  return (ids ?? []).map((id) => choices.find((choice) => choice.id === id)?.name ?? t("marketing.promotions.gone", "(deleted)"));
}

/** The items an offer covers: "All items", or what it names; and what it leaves out. */
export function describePromotionItems(targets: PromotionItems, excludes: PromotionItems, t: PromotionText, options: PromotionOptions): string {
  const parts = (items: PromotionItems) => [
    ...(items.productIds?.length ? [t("marketing.promotions.items.products", "{count} products", { count: items.productIds.length })] : []),
    ...namesOf(items.categoryIds, options.categories, t),
    ...namesOf(items.brandIds, options.brands, t),
  ];
  const covered = parts(targets);
  const left = parts(excludes);
  const base = covered.length > 0 ? covered.join(", ") : t("marketing.promotions.items.all", "All items");
  return left.length > 0 ? t("marketing.promotions.items.except", "{items}, except {left}", { items: base, left: left.join(", ") }) : base;
}

/** Who it is for. */
export function describePromotionWho(eligibility: PromotionEligibility, t: PromotionText, options: PromotionOptions): string {
  if ("tiers" in eligibility) return t("marketing.promotions.who.tiers", "Tier: {names}", { names: eligibility.tiers.join(", ") });
  if ("groups" in eligibility) return t("marketing.promotions.who.groups", "Group: {names}", { names: namesOf(eligibility.groups, options.groups, t).join(", ") });
  return t("marketing.promotions.who.everyone", "Everyone");
}

/** Where: every branch, or the ones named. */
export function describePromotionBranches(locationIds: string[] | null, t: PromotionText, options: PromotionOptions): string {
  if (!locationIds || locationIds.length === 0) return t("marketing.promotions.branches.all", "Every branch");
  return namesOf(locationIds, options.locations, t).join(", ");
}

/** A weekday's short name in the viewer's language: 0 is Sunday. */
export function weekdayName(day: number, locale: string): string {
  // 2026-11-01 was a Sunday.
  return new Date(Date.UTC(2026, 10, 1 + day)).toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" });
}

/** The days and hours it holds: "Fri 17:00–19:00", "Every day", or "" with no schedule. */
export function describePromotionSchedule(schedule: PromotionSchedule | null, t: PromotionText, locale: string): string {
  if (!schedule) return "";
  const days = schedule.days && schedule.days.length < 7 ? schedule.days.map((day) => weekdayName(day, locale)).join(", ") : t("marketing.promotions.schedule.everyDay", "Every day");
  return schedule.from && schedule.to ? t("marketing.promotions.schedule.daysHours", "{days} {from}–{to}", { days, from: schedule.from, to: schedule.to }) : days;
}
