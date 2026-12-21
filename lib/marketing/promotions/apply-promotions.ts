import { businessDay, businessMinuteOfDay, resolveTimeZone } from "@/lib/dates/business-time";
import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import type { PromotionItems, PromotionSchedule } from "@/lib/marketing/marketing-values";
import { readPromotionRules, type PromotionDefinition, type PromotionOff } from "./promotion-rules";

/**
 * The automatic offers worked into a cart (docs/CRM_PLAN.md P38–P41, D7): one
 * pure function the till and the server both call (`priceSaleLines`,
 * ./sale-promotions.ts), so what the cashier sees, offline too, is what the
 * sale stores. Client-safe; never a second copy.
 *
 * - An offer holds when it is switched on, inside its dates, at this branch,
 *   for this customer (everyone, their tier by name, their group), and inside
 *   its days and hours in the business's time zone (`from` after `to` runs
 *   past midnight; the days are those the window starts on).
 * - A line takes an offer when the offer's items take it in (any of its
 *   products, categories or brands; none named: every item) and its excludes
 *   do not. Never a gift card, a combo or its parts, or a line the cashier
 *   discounted by hand (P40). A group price is a price: the offer sits on it.
 * - One line, one offer, the customer's better one (D7): every offer is worked
 *   out on the lines still free, the one that saves the most takes its lines
 *   (ties to the lower id), and so on until none saves anything.
 * - What an offer takes off sits on its lines as an amount: a buy X get Y and
 *   a spend offer are shared over all their lines by price (P41), so a return
 *   of one item gives back its net share (`returnLineMoney`, unchanged).
 * - Only whole units count towards a buy X get Y.
 */

export interface PromotionCartLine {
  productId: string;
  /** The product's category and every category above it: an offer on "Drinks" covers "Drinks › Tea". */
  categoryIds?: readonly string[] | null;
  brandId?: string | null;
  /** One unit as charged: the shelf's, the customer's group price, or a typed one. */
  price: number;
  qty: number;
  /** "gift_card" takes no offer. */
  kind?: string | null;
  /** A combo's line, or one of its parts: takes no offer. */
  combo?: boolean;
  /** The cashier's own markdown: the line takes no offer. */
  lineDiscount?: { value?: number | null } | null;
}

export interface PromotionCart {
  lines: readonly PromotionCartLine[];
  locationId: string;
  currency: string;
  /** The business's (`settings.general.timezone`). */
  timeZone: string;
}

/** Who is buying, as an offer's eligibility reads them; null: a walk-in. */
export interface PromotionShopper {
  /** Their tier now (`tierView`); null while loyalty is off or they have none. */
  tierName: string | null;
  groupId: string | null;
}

/** What one offer took off one line, for the whole line. */
export interface PromotionLine {
  promotionId: string;
  /** What the receipt calls the offer. */
  label: string;
  amount: number;
}

export interface AppliedPromotions {
  /** By cart line: what came off it, or null. */
  lines: Array<PromotionLine | null>;
  /** Each offer that took something off, in the order it first appears on the cart. */
  offers: Array<{ promotionId: string; label: string; amount: number }>;
  /** All the offers took off. */
  saving: number;
}

const toDate = (value: Date | string | null) => (value === null ? null : value instanceof Date ? value : new Date(value));
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function inSchedule(schedule: PromotionSchedule | null, now: Date, timeZone: string): boolean {
  if (!schedule) return true;
  const day = businessDay(now, timeZone);
  const weekday = (offset: number) => {
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    return (new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 7 + offset) % 7;
  };
  const onDay = (offset: number) => !schedule.days || schedule.days.includes(weekday(offset));
  if (!schedule.from || !schedule.to) return onDay(0);
  const minute = businessMinuteOfDay(now, timeZone);
  const from = minutesOf(schedule.from);
  const to = minutesOf(schedule.to);
  if (from < to) return onDay(0) && minute >= from && minute < to;
  // Past midnight: the evening of a listed day, or the small hours after one.
  return (minute >= from && onDay(0)) || (minute < to && onDay(-1));
}

function forShopper(promotion: PromotionDefinition, shopper: PromotionShopper | null): boolean {
  const eligibility = promotion.eligibility;
  if (!eligibility || "everyone" in eligibility) return true;
  if (!shopper) return false;
  if ("tiers" in eligibility) {
    const tier = shopper.tierName?.trim().toLowerCase();
    return Boolean(tier) && eligibility.tiers.some((name) => name.trim().toLowerCase() === tier);
  }
  return Boolean(shopper.groupId) && eligibility.groups.includes(shopper.groupId!);
}

/** Whether an offer holds for this cart, now. */
export function promotionHolds(promotion: PromotionDefinition, cart: Pick<PromotionCart, "locationId" | "timeZone">, now: Date, shopper: PromotionShopper | null): boolean {
  if (!promotion.isActive) return false;
  const startsAt = toDate(promotion.startsAt);
  const endsAt = toDate(promotion.endsAt);
  if (startsAt && startsAt > now) return false;
  if (endsAt && endsAt <= now) return false;
  if (promotion.locationIds && promotion.locationIds.length > 0 && !promotion.locationIds.includes(cart.locationId)) return false;
  if (!forShopper(promotion, shopper)) return false;
  return inSchedule(promotion.schedule, now, resolveTimeZone(cart.timeZone));
}

function named(items: PromotionItems | null | undefined, line: PromotionCartLine): boolean {
  return Boolean(
    items?.productIds?.includes(line.productId) ||
      (items?.categoryIds?.length && line.categoryIds?.some((id) => items.categoryIds!.includes(id))) ||
      (line.brandId && items?.brandIds?.includes(line.brandId)),
  );
}

function namesAny(items: PromotionItems | null | undefined): boolean {
  return Boolean(items?.productIds?.length || items?.categoryIds?.length || items?.brandIds?.length);
}

/** Whether a line may take any offer at all (P40). */
export function lineTakesPromotions(line: PromotionCartLine): boolean {
  if (line.kind === "gift_card" || line.combo) return false;
  if (line.lineDiscount && Number(line.lineDiscount.value) > 0) return false;
  return line.qty > 0 && line.price > 0;
}

/** Whether an offer's items take the line in. */
export function promotionCovers(promotion: Pick<PromotionDefinition, "targets" | "excludes">, line: PromotionCartLine): boolean {
  if (namesAny(promotion.targets) && !named(promotion.targets, line)) return false;
  return !named(promotion.excludes, line);
}

/** One offer worked out on some lines: what each takes off (may be 0), and the lines it took. */
interface Worked {
  promotion: PromotionDefinition;
  amounts: Map<number, number>;
  total: number;
}

function offOf(off: PromotionOff, gross: number, units: number, currency: string): number {
  if (off.type === "percent") return quantizeToCurrency((gross * Math.min(100, off.value)) / 100, currency);
  return Math.min(gross, quantizeToCurrency(off.value * units, currency));
}

function work(promotion: PromotionDefinition, cart: PromotionCart, indexes: number[]): Worked | null {
  const { currency } = cart;
  const lines = cart.lines;
  const gross = (index: number) => quantizeToCurrency(lines[index]!.price * lines[index]!.qty, currency);
  const amounts = new Map<number, number>();
  const finish = (): Worked | null => {
    const total = quantizeToCurrency([...amounts.values()].reduce((sum, amount) => sum + amount, 0), currency);
    return total > 0 ? { promotion, amounts, total } : null;
  };
  switch (promotion.type) {
    case "price": {
      const rules = readPromotionRules("price", promotion.rules);
      if (!rules) return null;
      for (const index of indexes) {
        const line = lines[index]!;
        const amount =
          rules.price !== undefined
            ? quantizeToCurrency(Math.max(0, line.price - rules.price) * line.qty, currency)
            : quantizeToCurrency((gross(index) * rules.percentOff) / 100, currency);
        amounts.set(index, Math.min(gross(index), amount));
      }
      return finish();
    }
    case "quantity": {
      const rules = readPromotionRules("quantity", promotion.rules);
      if (!rules) return null;
      const units = indexes.reduce((sum, index) => sum + lines[index]!.qty, 0);
      if (units + 1e-9 < rules.minQty) return null;
      for (const index of indexes) amounts.set(index, offOf(rules.off, gross(index), lines[index]!.qty, currency));
      return finish();
    }
    case "spend": {
      const rules = readPromotionRules("spend", promotion.rules);
      if (!rules) return null;
      const grosses = indexes.map(gross);
      const base = quantizeToCurrency(grosses.reduce((sum, value) => sum + value, 0), currency);
      if (base <= 0 || base + 1e-9 < rules.minSpend) return null;
      const off = rules.off.type === "percent" ? quantizeToCurrency((base * rules.off.value) / 100, currency) : Math.min(base, quantizeToCurrency(rules.off.value, currency));
      allocateMoney(off, grosses, currency).forEach((share, position) => amounts.set(indexes[position]!, share));
      return finish();
    }
    case "buy_x_get_y": {
      const rules = readPromotionRules("buy_x_get_y", promotion.rules);
      if (!rules) return null;
      // Every whole unit, dearest first; each run of buy + get pays for the dearest and takes the rest off.
      const units = indexes
        .flatMap((index) => Array.from({ length: Math.floor(lines[index]!.qty + 1e-9) }, () => index))
        .sort((a, b) => lines[b]!.price - lines[a]!.price || a - b);
      const size = rules.buyQty + rules.getQty;
      const deals = Math.floor(units.length / size);
      if (deals === 0) return null;
      let off = 0;
      const dealValue = new Map<number, number>();
      units.slice(0, deals * size).forEach((index, position) => {
        const price = lines[index]!.price;
        dealValue.set(index, (dealValue.get(index) ?? 0) + price);
        if (position % size >= rules.buyQty) off += (price * rules.percentOff) / 100;
      });
      // The deal's saving over every line in it, by what its units in the deal cost (P41).
      const dealLines = [...dealValue.keys()].sort((a, b) => a - b);
      const shares = allocateMoney(
        quantizeToCurrency(off, currency),
        dealLines.map((index) => quantizeToCurrency(dealValue.get(index)!, currency)),
        currency,
      );
      dealLines.forEach((index, position) => amounts.set(index, Math.min(gross(index), shares[position]!)));
      return finish();
    }
    default:
      return null;
  }
}

/**
 * The offers worked into the cart: by line, what came off it and which offer
 * took it. `promotions` may hold offers that do not hold now (the till's
 * catalogue keeps them all); each is judged here.
 */
export function applyPromotions(
  cart: PromotionCart,
  promotions: readonly PromotionDefinition[],
  now: Date,
  customer: PromotionShopper | null,
): AppliedPromotions {
  const lines: Array<PromotionLine | null> = cart.lines.map(() => null);
  const open = new Set(cart.lines.map((line, index) => (lineTakesPromotions(line) ? index : -1)).filter((index) => index >= 0));
  let left = [...promotions]
    .filter((promotion) => promotionHolds(promotion, cart, now, customer))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  while (open.size > 0 && left.length > 0) {
    let best: Worked | null = null;
    for (const promotion of left) {
      const indexes = [...open].filter((index) => promotionCovers(promotion, cart.lines[index]!)).sort((a, b) => a - b);
      if (indexes.length === 0) continue;
      const worked = work(promotion, cart, indexes);
      if (worked && (!best || worked.total > best.total + 1e-9)) best = worked;
    }
    if (!best) break;
    const label = best.promotion.receiptLabel || best.promotion.name;
    for (const [index, amount] of best.amounts) {
      open.delete(index);
      if (amount > 0) lines[index] = { promotionId: best.promotion.id, label, amount };
    }
    left = left.filter((promotion) => promotion !== best!.promotion);
  }
  const offers: AppliedPromotions["offers"] = [];
  for (const line of lines) {
    if (!line) continue;
    const offer = offers.find((entry) => entry.promotionId === line.promotionId);
    if (offer) offer.amount = quantizeToCurrency(offer.amount + line.amount, cart.currency);
    else offers.push({ promotionId: line.promotionId, label: line.label, amount: line.amount });
  }
  return { lines, offers, saving: quantizeToCurrency(offers.reduce((sum, offer) => sum + offer.amount, 0), cart.currency) };
}

/** A line's offer as the sale's line discount: an amount off, told apart by its source. */
export function promotionLineDiscount(line: PromotionLine): { type: "amount"; value: number; source: "promotion"; promotionId: string; label: string } {
  return { type: "amount", value: line.amount, source: "promotion", promotionId: line.promotionId, label: line.label };
}
