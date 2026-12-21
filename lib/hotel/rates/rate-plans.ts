import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, hotelRatePlans, hotelRatePrices, hotelRoomTypes, type HotelMealPlan, type HotelRateKind, type HotelRatePlanRow, type HotelRatePriceRow, type HotelRoomTypeRow } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { newId } from "../../ids";
import { clean, failIf, HOTEL_KEYS, HOTEL_READERS, idOrNotFound, isDay, isId, moneyOk, problemsBag, requireHotel, textOrNull, wholeIn, type HotelViewer } from "../hotel-access";
import { hotelInventoryChanged } from "../channels/channel-hooks";
import { readHotelSettings } from "../hotel-settings";
import { nightsOf, occupancyProblem } from "../reservations/stay-rules";
import { planStayProblem, quoteNights, type DatedPrice, type NightPrice, type PricingPlan } from "./rate-rules";

/**
 * BT H1 Hotel (D-781): nightly rates and meal plans. A rate plan (`hotel_rate_plans`) belongs to one room type: its kind
 * (standard, corporate, agent, long stay, promo), its meal plan (room only, breakfast, half board, full board), weekday and
 * weekend prices for a room at the type's base occupancy, extra adult/child/bed prices, the nights it needs (a long-stay
 * plan's minimum), the nights it sells, and the company or agent it is for. One plan per type is the default (the one a
 * booking takes when none is named). Its dated and season prices (`hotel_rate_prices`) are saved with it, replaced whole
 * (the old rows `void`). `hotel.setup` writes; whoever reads the hotel reads. The quote is what a booking would post.
 */

export const RATE_KINDS: readonly HotelRateKind[] = ["standard", "corporate", "agent", "long_stay", "promo"];
export const MEAL_PLANS: readonly HotelMealPlan[] = ["room_only", "breakfast", "half_board", "full_board"];

export interface RatePriceInput {
  label?: string | null;
  fromDate: string;
  toDate: string;
  price: number;
  weekendPrice?: number | null;
}

export interface RatePlanInput {
  roomTypeId: string;
  name: string;
  code?: string | null;
  kind?: HotelRateKind;
  mealPlan?: HotelMealPlan;
  customerId?: string | null;
  minNights?: number;
  maxNights?: number | null;
  weekdayPrice: number;
  weekendPrice?: number | null;
  extraAdultPrice?: number;
  extraChildPrice?: number;
  extraBedPrice?: number;
  validFrom?: string | null;
  validTo?: string | null;
  isDefault?: boolean;
  note?: string | null;
  /** Left out: the dated prices stay as they are. */
  prices?: RatePriceInput[];
}

export interface RatePriceView {
  id: string;
  label: string | null;
  fromDate: string;
  toDate: string;
  price: number;
  weekendPrice: number | null;
}

export interface RatePlanView {
  id: string;
  roomType: { id: string; name: string };
  name: string;
  code: string | null;
  kind: HotelRateKind;
  mealPlan: HotelMealPlan;
  customer: { id: string; name: string } | null;
  minNights: number;
  maxNights: number | null;
  weekdayPrice: number;
  weekendPrice: number | null;
  extraAdultPrice: number;
  extraChildPrice: number;
  extraBedPrice: number;
  validFrom: string | null;
  validTo: string | null;
  isDefault: boolean;
  note: string | null;
  status: "active" | "archived";
  prices: RatePriceView[];
  updatedAt: string;
}

export function pricingPlanOf(row: HotelRatePlanRow): PricingPlan {
  return {
    weekdayPrice: row.weekdayPrice,
    weekendPrice: row.weekendPrice ?? null,
    extraAdultPrice: row.extraAdultPrice,
    extraChildPrice: row.extraChildPrice,
    extraBedPrice: row.extraBedPrice,
    minNights: row.minNights,
    maxNights: row.maxNights ?? null,
    validFrom: row.validFrom ?? null,
    validTo: row.validTo ?? null,
  };
}

export const datedPriceOf = (row: HotelRatePriceRow): DatedPrice => ({ fromDate: row.fromDate, toDate: row.toDate, price: row.price, weekendPrice: row.weekendPrice ?? null });

function priceView(row: HotelRatePriceRow): RatePriceView {
  return { id: row._id, label: row.label ?? null, fromDate: row.fromDate, toDate: row.toDate, price: row.price, weekendPrice: row.weekendPrice ?? null };
}

function planView(row: HotelRatePlanRow, typeName: string, customerName: string | null, prices: HotelRatePriceRow[]): RatePlanView {
  return {
    id: row._id,
    roomType: { id: row.roomTypeId, name: typeName },
    name: row.name,
    code: row.code ?? null,
    kind: row.kind,
    mealPlan: row.mealPlan,
    customer: row.customerId ? { id: row.customerId, name: customerName ?? "" } : null,
    minNights: row.minNights,
    maxNights: row.maxNights ?? null,
    weekdayPrice: row.weekdayPrice,
    weekendPrice: row.weekendPrice ?? null,
    extraAdultPrice: row.extraAdultPrice,
    extraChildPrice: row.extraChildPrice,
    extraBedPrice: row.extraBedPrice,
    validFrom: row.validFrom ?? null,
    validTo: row.validTo ?? null,
    isDefault: row.isDefault,
    note: row.note ?? null,
    status: row.status,
    prices: prices.map(priceView),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Active dated prices of plans, oldest first (the pricing rule's tie-break), by plan. Internal. */
export async function datedPricesOf(planIds: readonly string[], executor: Executor = db): Promise<Map<string, HotelRatePriceRow[]>> {
  const map = new Map<string, HotelRatePriceRow[]>();
  if (!planIds.length) return map;
  const rows = await executor
    .select()
    .from(hotelRatePrices)
    .where(and(inArray(hotelRatePrices.ratePlanId, [...planIds]), eq(hotelRatePrices.status, "active")))
    .orderBy(asc(hotelRatePrices.createdAt), asc(hotelRatePrices._id));
  for (const row of rows) map.set(row.ratePlanId, [...(map.get(row.ratePlanId) ?? []), row]);
  return map;
}

export async function findRatePlans(query: { roomTypeId?: string; status?: "active" | "archived" }, viewer: HotelViewer): Promise<RatePlanView[]> {
  requireHotel(viewer, HOTEL_READERS);
  const conditions = [eq(hotelRatePlans.status, query.status ?? "active")];
  if (query.roomTypeId) conditions.push(eq(hotelRatePlans.roomTypeId, query.roomTypeId.toLowerCase()));
  const rows = await db
    .select({ plan: hotelRatePlans, typeName: hotelRoomTypes.name, customerName: customers.name })
    .from(hotelRatePlans)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRatePlans.roomTypeId))
    .leftJoin(customers, eq(customers._id, hotelRatePlans.customerId))
    .where(and(...conditions))
    .orderBy(asc(hotelRoomTypes.sortOrder), asc(hotelRoomTypes.name), asc(hotelRatePlans.name));
  const prices = await datedPricesOf(rows.map((row) => row.plan._id));
  return rows.map((row) => planView(row.plan, row.typeName, row.customerName ?? null, prices.get(row.plan._id) ?? []));
}

export async function readRatePlan(id: string, viewer: HotelViewer): Promise<RatePlanView> {
  requireHotel(viewer, HOTEL_READERS);
  const planId = idOrNotFound(id, "Rate plan not found");
  const [row] = await db
    .select({ plan: hotelRatePlans, typeName: hotelRoomTypes.name, customerName: customers.name })
    .from(hotelRatePlans)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRatePlans.roomTypeId))
    .leftJoin(customers, eq(customers._id, hotelRatePlans.customerId))
    .where(eq(hotelRatePlans._id, planId))
    .limit(1);
  if (!row) throw new NotFoundError("Rate plan not found");
  const prices = await datedPricesOf([planId]);
  return planView(row.plan, row.typeName, row.customerName ?? null, prices.get(planId) ?? []);
}

/** The problems of a rate plan, by field (pure). */
export function ratePlanProblems(input: RatePlanInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!isId(input.roomTypeId)) add("roomTypeId", "Pick the room type");
  const name = clean(input.name);
  if (!name) add("name", "Name the rate plan");
  else if (name.length > 80) add("name", "At most 80 characters");
  if (clean(input.code).length > 20) add("code", "At most 20 characters");
  if (input.kind !== undefined && !RATE_KINDS.includes(input.kind)) add("kind", "Standard, corporate, agent, long stay or promo");
  if (input.mealPlan !== undefined && !MEAL_PLANS.includes(input.mealPlan)) add("mealPlan", "Room only, breakfast, half board or full board");
  if (input.customerId !== undefined && input.customerId !== null && !isId(input.customerId)) add("customerId", "Pick the company or agent");
  if ((input.kind === "corporate" || input.kind === "agent") && !input.customerId) add("customerId", input.kind === "agent" ? "Pick the agent" : "Pick the company");
  const minNights = input.minNights ?? 1;
  if (!wholeIn(minNights, 1, 365)) add("minNights", "1 to 365 nights");
  if (input.kind === "long_stay" && minNights < 2) add("minNights", "A long-stay rate needs at least 2 nights");
  if (input.maxNights !== undefined && input.maxNights !== null && (!wholeIn(input.maxNights, 1, 365) || input.maxNights < minNights)) add("maxNights", "At least the minimum, at most 365");
  if (!moneyOk(input.weekdayPrice)) add("weekdayPrice", "A price of 0 or more");
  for (const key of ["weekendPrice"] as const) if (input[key] !== undefined && input[key] !== null && !moneyOk(input[key])) add(key, "A price of 0 or more");
  for (const key of ["extraAdultPrice", "extraChildPrice", "extraBedPrice"] as const) if (input[key] !== undefined && !moneyOk(input[key])) add(key, "A price of 0 or more");
  if (input.validFrom !== undefined && input.validFrom !== null && !isDay(input.validFrom)) add("validFrom", "A day as YYYY-MM-DD");
  if (input.validTo !== undefined && input.validTo !== null && !isDay(input.validTo)) add("validTo", "A day as YYYY-MM-DD");
  if (input.validFrom && input.validTo && input.validTo < input.validFrom) add("validTo", "On or after the first night");
  if (clean(input.note).length > 300) add("note", "At most 300 characters");
  if (input.prices !== undefined) {
    if (!Array.isArray(input.prices) || input.prices.length > 200) add("prices", "At most 200 dated prices");
    else
      input.prices.forEach((price, index) => {
        if (!isDay(price.fromDate) || !isDay(price.toDate)) add(`prices.${index}`, "Days as YYYY-MM-DD");
        else if (price.toDate < price.fromDate) add(`prices.${index}`, "The last night on or after the first");
        else if ((Date.parse(price.toDate) - Date.parse(price.fromDate)) / 86_400_000 > 366) add(`prices.${index}`, "At most a year");
        if (!moneyOk(price.price) || (price.weekendPrice !== undefined && price.weekendPrice !== null && !moneyOk(price.weekendPrice))) add(`prices.${index}`, "A price of 0 or more");
        if (clean(price.label).length > 80) add(`prices.${index}`, "A label of at most 80 characters");
      });
  }
  return problems;
}

export async function saveRatePlan(id: string | null, input: RatePlanInput, viewer: HotelViewer): Promise<RatePlanView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  failIf(ratePlanProblems(input));
  const roomTypeId = input.roomTypeId.toLowerCase();
  const [type] = await db.select({ id: hotelRoomTypes._id, status: hotelRoomTypes.status }).from(hotelRoomTypes).where(eq(hotelRoomTypes._id, roomTypeId)).limit(1);
  if (!type || type.status !== "active") throw new ValidationError({ roomTypeId: ["Room type not found"] });
  const customerId = input.customerId ? input.customerId.toLowerCase() : null;
  if (customerId) {
    const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
  }
  const values = {
    roomTypeId,
    name: clean(input.name),
    code: textOrNull(input.code)?.toUpperCase() ?? null,
    kind: input.kind ?? "standard",
    mealPlan: input.mealPlan ?? "room_only",
    customerId,
    minNights: input.minNights ?? 1,
    maxNights: input.maxNights ?? null,
    weekdayPrice: input.weekdayPrice,
    weekendPrice: input.weekendPrice ?? null,
    extraAdultPrice: input.extraAdultPrice ?? 0,
    extraChildPrice: input.extraChildPrice ?? 0,
    extraBedPrice: input.extraBedPrice ?? 0,
    validFrom: input.validFrom ?? null,
    validTo: input.validTo ?? null,
    isDefault: input.isDefault ?? false,
    note: textOrNull(input.note),
  };
  const planId = id ? idOrNotFound(id, "Rate plan not found") : newId();
  try {
    await withTransaction("hotel.ratePlan.save", async (tx) => {
      // One default per room type: the plan made default takes the place of the old one.
      if (values.isDefault) await tx.update(hotelRatePlans).set({ isDefault: false, updatedAt: new Date() }).where(and(eq(hotelRatePlans.roomTypeId, roomTypeId), eq(hotelRatePlans.isDefault, true), ne(hotelRatePlans._id, planId)));
      if (id) {
        const [row] = await tx.update(hotelRatePlans).set({ ...values, updatedAt: new Date() }).where(eq(hotelRatePlans._id, planId)).returning({ id: hotelRatePlans._id });
        if (!row) throw new NotFoundError("Rate plan not found");
      } else {
        await tx.insert(hotelRatePlans).values({ _id: planId, ...values });
      }
      if (input.prices !== undefined) {
        await tx.update(hotelRatePrices).set({ status: "void", updatedAt: new Date() }).where(and(eq(hotelRatePrices.ratePlanId, planId), eq(hotelRatePrices.status, "active")));
        if (input.prices.length) {
          await tx.insert(hotelRatePrices).values(
            input.prices.map((price) => ({ _id: newId(), ratePlanId: planId, label: textOrNull(price.label), fromDate: price.fromDate, toDate: price.toDate, price: price.price, weekendPrice: price.weekendPrice ?? null })),
          );
        }
      }
      // BT H4 (D-788): a price or a minimum stay changed: the channels are told the type's next year.
      await hotelInventoryChanged(tx, { roomTypeIds: [roomTypeId] });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["This room type has a rate plan with this name"] });
    throw error;
  }
  return readRatePlan(planId, viewer);
}

export async function setRatePlanStatus(id: string, status: "active" | "archived", viewer: HotelViewer): Promise<RatePlanView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  const planId = idOrNotFound(id, "Rate plan not found");
  try {
    const [row] = await db
      .update(hotelRatePlans)
      .set({ status, ...(status === "archived" ? { isDefault: false } : {}), updatedAt: new Date() })
      .where(eq(hotelRatePlans._id, planId))
      .returning({ id: hotelRatePlans._id, roomTypeId: hotelRatePlans.roomTypeId });
    if (!row) throw new NotFoundError("Rate plan not found");
    // BT H4 (D-788): a plan sold or no longer sold: the channels are told the type's next year.
    await hotelInventoryChanged(db, { roomTypeIds: [row.roomTypeId] });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["An active plan of this room type has this name"] });
    throw error;
  }
  return readRatePlan(planId, viewer);
}

/** What the booking needs to price a line: the plan (or none), its dated prices, the type. Internal. */
export interface LinePricing {
  plan: HotelRatePlanRow | null;
  prices: DatedPrice[];
  type: HotelRoomTypeRow;
}

/**
 * The plan a line is priced by: the one named (active, of this type), else the type's default; refused when the plan is
 * for another company or agent than the booker, or does not sell these nights. Null plan only with a typed rate.
 */
export async function pricingFor(
  executor: Executor,
  input: { roomTypeId: string; ratePlanId: string | null; nightlyRate: number | null; bookerCustomerId: string | null; nights: readonly string[] },
  field: string,
): Promise<LinePricing> {
  const [type] = await executor.select().from(hotelRoomTypes).where(eq(hotelRoomTypes._id, input.roomTypeId)).limit(1);
  if (!type || type.status !== "active") throw new ValidationError({ [field]: ["Room type not found"] });
  let plan: HotelRatePlanRow | null = null;
  if (input.ratePlanId) {
    const [named] = await executor.select().from(hotelRatePlans).where(eq(hotelRatePlans._id, input.ratePlanId)).limit(1);
    if (!named || named.status !== "active" || named.roomTypeId !== type._id) throw new ValidationError({ [field]: [`This rate plan is not one of ${type.name}'s`] });
    plan = named;
  } else {
    const [found] = await executor.select().from(hotelRatePlans).where(and(eq(hotelRatePlans.roomTypeId, type._id), eq(hotelRatePlans.isDefault, true), eq(hotelRatePlans.status, "active"))).limit(1);
    plan = found ?? null;
  }
  if (!plan && input.nightlyRate === null) throw new ValidationError({ [field]: [`${type.name} has no default rate plan: pick one or type the rate`] });
  if (plan) {
    if (plan.customerId && plan.customerId !== input.bookerCustomerId) throw new ValidationError({ [field]: [`The rate "${plan.name}" is for one company's or agent's bookings`] });
    const problem = planStayProblem(pricingPlanOf(plan), input.nights);
    if (problem) throw new ValidationError({ [field]: [problem] });
  }
  const prices = plan ? ((await datedPricesOf([plan._id], executor)).get(plan._id) ?? []).map(datedPriceOf) : [];
  return { plan, prices, type };
}

export interface QuoteInput {
  roomTypeId: string;
  ratePlanId?: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children?: number;
  extraBeds?: number;
  nightlyRate?: number | null;
  bookerCustomerId?: string | null;
}

export interface StayQuote {
  roomType: { id: string; name: string };
  ratePlan: { id: string; name: string; mealPlan: HotelMealPlan } | null;
  nights: NightPrice[];
  total: number;
}

/** What a booking of this room type for these nights and people would post, night by night (nothing is written). */
export async function quoteStay(input: QuoteInput, viewer: HotelViewer): Promise<StayQuote> {
  requireHotel(viewer, HOTEL_READERS);
  const { problems, add } = problemsBag();
  if (!isId(input.roomTypeId)) add("roomTypeId", "Pick the room type");
  if (!isDay(input.arrival)) add("arrival", "A day as YYYY-MM-DD");
  if (!isDay(input.departure)) add("departure", "A day as YYYY-MM-DD");
  else if (isDay(input.arrival) && input.departure <= input.arrival) add("departure", "After the arrival");
  if (!wholeIn(input.adults, 1, 20)) add("adults", "1 to 20 adults");
  if (input.nightlyRate !== undefined && input.nightlyRate !== null) {
    if (!moneyOk(input.nightlyRate)) add("nightlyRate", "A price of 0 or more");
    else requireHotel(viewer, HOTEL_KEYS.rateOverride, "You may not type a room's rate");
  }
  failIf(problems);
  const settings = await readHotelSettings();
  const nights = nightsOf(input.arrival, input.departure);
  if (nights.length > settings.maxStayNights) throw new ValidationError({ departure: [`At most ${settings.maxStayNights} nights`] });
  const pricing = await pricingFor(
    db,
    { roomTypeId: input.roomTypeId.toLowerCase(), ratePlanId: input.ratePlanId ? input.ratePlanId.toLowerCase() : null, nightlyRate: input.nightlyRate ?? null, bookerCustomerId: input.bookerCustomerId ? input.bookerCustomerId.toLowerCase() : null, nights },
    "ratePlanId",
  );
  const people = { adults: input.adults, children: input.children ?? 0, extraBeds: input.extraBeds ?? 0 };
  const fits = occupancyProblem(people, pricing.type);
  if (fits) throw new ValidationError({ adults: [fits] });
  const quote = quoteNights(pricing.plan ? pricingPlanOf(pricing.plan) : null, pricing.prices, nights, settings.weekendNights, { ...people, baseAdults: pricing.type.baseAdults, baseChildren: pricing.type.baseChildren }, input.nightlyRate ?? null);
  return {
    roomType: { id: pricing.type._id, name: pricing.type.name },
    ratePlan: pricing.plan ? { id: pricing.plan._id, name: pricing.plan.name, mealPlan: pricing.plan.mealPlan } : null,
    nights: quote.nights,
    total: quote.total,
  };
}
