import { daysBetween, round4 } from "../hotel-access";
import { isWeekendNight } from "../reservations/stay-rules";

/**
 * BT H1 Hotel (D-781): a night's price, pure (no database). The booking posts each night's figures on its room-night row
 * (`hotel_room_nights`: rate, extra adults, extra children, extra beds, amount) and never works them out again: a plan
 * changed later leaves a booked night as it was.
 *
 * The room rate of a night, in this order:
 *   1. a rate typed by hand (`hotel.rate_override`): `manual`;
 *   2. the plan's dated or season price covering the night, the narrowest span first (a single day beats a season), the
 *      later one on a tie; its weekend price on a weekend night when it has one: `dated`;
 *   3. the plan's weekend price on a weekend night (the shop's weekend nights, Settings): `weekend`;
 *   4. the plan's weekday price: `weekday`.
 * The plan's price covers its base occupancy (the room type's base adults and children) and its meals (room only,
 * breakfast, half board, full board); each adult and child above the base and each extra bed add the plan's extra
 * prices for the night. Figures are rounded to 4 places, as money is stored.
 */

export interface PricingPlan {
  weekdayPrice: number;
  weekendPrice: number | null;
  extraAdultPrice: number;
  extraChildPrice: number;
  extraBedPrice: number;
  minNights: number;
  maxNights: number | null;
  validFrom: string | null;
  validTo: string | null;
}

export interface DatedPrice {
  fromDate: string;
  toDate: string;
  price: number;
  weekendPrice: number | null;
}

export interface PricingPeople {
  adults: number;
  children: number;
  extraBeds: number;
  baseAdults: number;
  baseChildren: number;
}

export type PriceSource = "weekday" | "weekend" | "dated" | "manual";

export interface NightPrice {
  night: string;
  source: PriceSource;
  rate: number;
  extraAdults: number;
  extraChildren: number;
  extraBeds: number;
  amount: number;
}

/** The dated price covering a night: the narrowest span, the later in the list on a tie (callers list oldest first). */
export function datedPriceFor(prices: readonly DatedPrice[], night: string): DatedPrice | null {
  let best: DatedPrice | null = null;
  for (const price of prices) {
    if (night < price.fromDate || night > price.toDate) continue;
    if (!best || daysBetween(price.fromDate, price.toDate) <= daysBetween(best.fromDate, best.toDate)) best = price;
  }
  return best;
}

export function priceNight(
  plan: PricingPlan | null,
  prices: readonly DatedPrice[],
  night: string,
  weekendNights: readonly number[],
  people: PricingPeople,
  override: number | null = null,
): NightPrice {
  const weekend = isWeekendNight(night, weekendNights);
  let rate = 0;
  let source: PriceSource = "weekday";
  if (override !== null) {
    rate = override;
    source = "manual";
  } else if (plan) {
    const dated = datedPriceFor(prices, night);
    if (dated) {
      rate = weekend && dated.weekendPrice !== null ? dated.weekendPrice : dated.price;
      source = "dated";
    } else if (weekend && plan.weekendPrice !== null) {
      rate = plan.weekendPrice;
      source = "weekend";
    } else {
      rate = plan.weekdayPrice;
    }
  }
  const extraAdults = plan ? round4(Math.max(0, people.adults - people.baseAdults) * plan.extraAdultPrice) : 0;
  const extraChildren = plan ? round4(Math.max(0, people.children - people.baseChildren) * plan.extraChildPrice) : 0;
  const extraBeds = plan ? round4(Math.max(0, people.extraBeds) * plan.extraBedPrice) : 0;
  rate = round4(rate);
  return { night, source, rate, extraAdults, extraChildren, extraBeds, amount: round4(rate + extraAdults + extraChildren + extraBeds) };
}

export function quoteNights(
  plan: PricingPlan | null,
  prices: readonly DatedPrice[],
  nights: readonly string[],
  weekendNights: readonly number[],
  people: PricingPeople,
  override: number | null = null,
): { nights: NightPrice[]; total: number } {
  const priced = nights.map((night) => priceNight(plan, prices, night, weekendNights, people, override));
  return { nights: priced, total: round4(priced.reduce((sum, night) => sum + night.amount, 0)) };
}

/** Why a plan cannot price this stay (too few or too many nights, a night it does not sell), or null. */
export function planStayProblem(plan: PricingPlan, nights: readonly string[]): string | null {
  if (nights.length < plan.minNights) return `This rate needs at least ${plan.minNights} nights`;
  if (plan.maxNights !== null && nights.length > plan.maxNights) return `This rate is for at most ${plan.maxNights} nights`;
  const outside = nights.find((night) => (plan.validFrom !== null && night < plan.validFrom) || (plan.validTo !== null && night > plan.validTo));
  if (outside) return `This rate is not sold for the night of ${outside}`;
  return null;
}
