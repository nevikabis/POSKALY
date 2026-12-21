import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { categories, ctrEvents, ctrEventSessions, ctrProductionRuns, ctrSessionMenuLines, locations, products, productVariants, stockLevels } from "@/lib/pg/schema";
import type { CateringProductionRunStatus } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isDay } from "@/lib/dates/business-time";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { readIngredientItems, readRecipeUnits, recipeItemKey } from "@/lib/recipes/recipe-catalog";
import { recipesFor } from "@/lib/recipes/recipe-depletion";
import { scaleRecipe, sumScaled, type ScaledIngredient } from "@/lib/recipes/recipe-scale";
import { kitchenRouterAt } from "@/lib/restaurant/stations";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import {
  assertBranch,
  assertMayRead,
  assertProductionAvailable,
  businessToday,
  idOrNotFound,
  mayPlan,
  PRODUCTION_EVENT_STATUSES,
  PRODUCTION_SESSION_STATUSES,
} from "./production-access";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ rows 9–10, §৫ "কাঁচামালের ঘাটতি"): what the kitchen cooks
 * and what it needs.
 *
 * A session's dishes are its menu lines that name a product and are cooked (`dish` and `extra`: the chosen dishes of a
 * package and the dishes added; a `package` line is the price, never cooked). A dish's portions are
 *
 *   guests × portion per guest × (1 + Settings → Catering productionBufferPercent ÷ 100)
 *
 * (the line's `qty` instead, a fixed count of portions, when it names no portion per guest), the guests being the session's
 * guaranteed count once set, else the expected. Each dish's recipe (the variant's own, else the product's) scaled by its
 * portions (recipe-scale.ts, the formula a sale's depletion uses) gives its ingredients, in their stock units.
 *
 * The plan of a day sums, at one branch, the sessions served that day of every event that is confirmed, in production or
 * served; the prep sheet groups its dishes by kitchen station (the first station a dish goes to, restaurant/stations.ts)
 * when the branch has stations, else by category (a hotel has none).
 *
 * Shortage is a forecast, nothing is reserved (the `reserved` seam stays open):
 *
 *   shortage = max(0, still to issue − (on hand − planned for other events))
 *
 * where "still to issue" leaves out sessions whose ingredients already left stock (a run issued or closed), and "planned
 * for other events" is the need of the other sessions at the branch, from today up to the day (a session view: up to its
 * own day, the same day's others included), not yet issued. Example: need 100, on hand 80, others 20: short 40.
 */

/** At most this many sessions in one forecast window (a busy caterer's month at one branch). */
const MAX_WINDOW_SESSIONS = 500;

export interface PlannedDish {
  menuLineId: string;
  productId: string;
  variantId: string | null;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  portions: number;
  hasRecipe: boolean;
  ingredients: ScaledIngredient[];
}

export interface SessionPlan {
  sessionId: string;
  sessionName: string;
  eventId: string;
  eventNumber: string;
  eventStatus: string;
  locationId: string;
  serveDate: string;
  serveAt: string | null;
  sessionStatus: string;
  guests: number;
  bufferPercent: number;
  dishes: PlannedDish[];
  ingredients: ScaledIngredient[];
  /** The session's run that is not void, if any. */
  run: { id: string; status: CateringProductionRunStatus } | null;
  /** Its ingredients already left stock (a run issued or closed). */
  issued: boolean;
  problems: string[];
}

export interface IngredientForecast extends ScaledIngredient {
  /** What the plan needs in all. */
  need: number;
  /** What is still to leave stock (sessions not issued yet). */
  toIssue: number;
  onHand: number;
  plannedForOthers: number;
  shortage: number;
}

export interface PrepGroup {
  key: string;
  /** A station's or a category's name. */
  name: string;
  by: "station" | "category";
  dishes: Array<{ productId: string; variantId: string | null; name: string; portions: number; sessions: Array<{ sessionId: string; label: string; portions: number }>; ingredients: ScaledIngredient[]; hasRecipe: boolean }>;
}

export interface DayPlanView {
  day: string;
  location: { id: string; name: string };
  bufferPercent: number;
  sessions: SessionPlan[];
  prepSheet: { by: "station" | "category"; groups: PrepGroup[] };
  ingredients: IngredientForecast[];
  shortages: IngredientForecast[];
  problems: string[];
  can: { plan: boolean };
}

export interface SessionRow {
  sessionId: string;
  sessionName: string;
  eventId: string;
  eventNumber: string;
  eventStatus: string;
  locationId: string;
  serveDate: string;
  serveAt: Date | string | null;
  sessionStatus: string;
  guestsExpected: number | null;
  guestsGuaranteed: number | null;
}

const sessionColumns = {
  sessionId: ctrEventSessions._id,
  sessionName: ctrEventSessions.name,
  eventId: ctrEvents._id,
  eventNumber: ctrEvents.number,
  eventStatus: ctrEvents.status,
  locationId: ctrEvents.locationId,
  serveDate: ctrEventSessions.serveDate,
  serveAt: ctrEventSessions.serveAt,
  sessionStatus: ctrEventSessions.status,
  guestsExpected: ctrEventSessions.guestsExpected,
  guestsGuaranteed: ctrEventSessions.guestsGuaranteed,
};

function guestsOf(row: Pick<SessionRow, "guestsExpected" | "guestsGuaranteed">): number {
  const guaranteed = row.guestsGuaranteed === null || row.guestsGuaranteed === undefined ? null : Number(row.guestsGuaranteed);
  return Math.max(0, guaranteed ?? Number(row.guestsExpected ?? 0));
}

const isoOrNull = (value: Date | string | null | undefined) => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value));

/** The sessions of active events at a branch served in a window of days, in serving order. */
async function sessionsIn(locationId: string, from: string, to: string, executor: Executor): Promise<SessionRow[]> {
  const rows = await executor
    .select(sessionColumns)
    .from(ctrEventSessions)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
    .where(
      and(
        eq(ctrEvents.locationId, locationId),
        inArray(ctrEvents.status, [...PRODUCTION_EVENT_STATUSES] as never[]),
        inArray(ctrEventSessions.status, [...PRODUCTION_SESSION_STATUSES] as never[]),
        gte(ctrEventSessions.serveDate, from),
        lte(ctrEventSessions.serveDate, to),
      ),
    )
    .orderBy(asc(ctrEventSessions.serveDate), asc(ctrEventSessions.serveAt), asc(ctrEventSessions._id))
    .limit(MAX_WINDOW_SESSIONS + 1);
  if (rows.length > MAX_WINDOW_SESSIONS) throw new ValidationError({ day: [`More than ${MAX_WINDOW_SESSIONS} sessions in the window: plan a nearer day`] });
  return rows as SessionRow[];
}

/** The plans of these sessions: their dishes, portions and ingredients, and their runs. */
export async function plansOf(rows: readonly SessionRow[], bufferPercent: number, executor: Executor = db): Promise<SessionPlan[]> {
  if (rows.length === 0) return [];
  const sessionIds = rows.map((row) => row.sessionId);
  const [menu, runs] = [
    await executor
      .select({
        _id: ctrSessionMenuLines._id,
        sessionId: ctrSessionMenuLines.sessionId,
        kind: ctrSessionMenuLines.kind,
        productId: ctrSessionMenuLines.productId,
        variantId: ctrSessionMenuLines.variantId,
        portionPerGuest: ctrSessionMenuLines.portionPerGuest,
        qty: ctrSessionMenuLines.qty,
      })
      .from(ctrSessionMenuLines)
      .where(inArray(ctrSessionMenuLines.sessionId, sessionIds))
      .orderBy(asc(ctrSessionMenuLines.sessionId), asc(ctrSessionMenuLines._id)),
    await executor
      .select({ id: ctrProductionRuns._id, sessionId: ctrProductionRuns.sessionId, status: ctrProductionRuns.status })
      .from(ctrProductionRuns)
      .where(and(inArray(ctrProductionRuns.sessionId, sessionIds), ne(ctrProductionRuns.status, "void"))),
  ];
  const dishes = menu.filter((line) => (line.kind === "dish" || line.kind === "extra") && line.productId);
  const items = dishes.map((line) => ({ productId: String(line.productId), variantId: line.variantId ?? null }));
  const productIds = [...new Set(items.map((item) => item.productId))];
  const [recipes, productRows, variantRows] = [
    await recipesFor(items, executor),
    productIds.length
      ? await executor
          .select({ id: products._id, name: products.name, categoryId: products.categoryId, categoryName: categories.name })
          .from(products)
          .leftJoin(categories, eq(categories._id, products.categoryId))
          .where(inArray(products._id, productIds))
      : [],
    productIds.length ? await executor.select({ id: productVariants._id, name: productVariants.name }).from(productVariants).where(inArray(productVariants.productId, productIds)) : [],
  ];
  const allLines = [...recipes.values()].flatMap((recipe) => recipe.lines);
  const ingredientItems = await readIngredientItems(allLines, executor);
  const units = await readRecipeUnits(allLines.map((line) => line.unitId), executor);
  const productOf = new Map(productRows.map((row) => [row.id, row]));
  const variantName = new Map(variantRows.map((row) => [row.id, row.name]));
  const runOf = new Map(runs.map((run) => [run.sessionId, run]));
  const factor = 1 + Math.max(0, bufferPercent) / 100;

  return rows.map((row) => {
    const guests = guestsOf(row);
    const problems = new Set<string>();
    const planned: PlannedDish[] = dishes
      .filter((line) => line.sessionId === row.sessionId)
      .map((line) => {
        const productId = String(line.productId);
        const variantId = line.variantId ?? null;
        const product = productOf.get(productId);
        const perGuest = line.portionPerGuest === null || line.portionPerGuest === undefined ? null : Number(line.portionPerGuest);
        const base = perGuest !== null && perGuest > 0 ? guests * perGuest : Math.max(0, Number(line.qty ?? 0));
        const portions = roundQuantity(base * factor);
        const recipe = recipes.get(recipeItemKey({ productId, variantId }));
        const name = `${product?.name ?? "Dish"}${variantId && variantName.get(variantId) ? ` / ${variantName.get(variantId)}` : ""}`;
        if (!recipe) problems.add(`${name}: no recipe, nothing planned for it`);
        const ingredients = recipe ? scaleRecipe({ lines: recipe.lines.map((entry) => ({ ...entry, yieldQty: recipe.yieldQty })), portions, items: ingredientItems, units, problems }) : [];
        return { menuLineId: line._id, productId, variantId, name, categoryId: product?.categoryId ?? null, categoryName: product?.categoryName ?? null, portions, hasRecipe: Boolean(recipe), ingredients };
      });
    const run = runOf.get(row.sessionId) ?? null;
    return {
      sessionId: row.sessionId,
      sessionName: row.sessionName,
      eventId: row.eventId,
      eventNumber: row.eventNumber,
      eventStatus: row.eventStatus,
      locationId: row.locationId,
      serveDate: String(row.serveDate),
      serveAt: isoOrNull(row.serveAt),
      sessionStatus: row.sessionStatus,
      guests,
      bufferPercent,
      dishes: planned,
      ingredients: sumScaled(planned.map((dish) => dish.ingredients)),
      run: run ? { id: run.id, status: run.status } : null,
      issued: run ? run.status === "issued" || run.status === "closed" : false,
      problems: [...problems],
    };
  });
}

/** Units on hand at a branch, by `recipeItemKey`. */
async function onHandAt(locationId: string, items: ReadonlyArray<{ productId: string; variantId: string | null }>, executor: Executor): Promise<Map<string, number>> {
  const ids = [...new Set(items.map((item) => item.productId))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, locationId), inArray(stockLevels.productId, ids)));
  const held = new Map<string, number>();
  for (const row of rows) {
    const key = recipeItemKey({ productId: row.productId, variantId: row.variantId ?? null });
    held.set(key, (held.get(key) ?? 0) + Number(row.onHand));
  }
  return held;
}

/** The forecast of `mine` (the plan being looked at) against the others' need, at a branch. */
async function forecast(locationId: string, mine: readonly SessionPlan[], others: readonly SessionPlan[], executor: Executor): Promise<IngredientForecast[]> {
  const need = sumScaled(mine.map((plan) => plan.ingredients));
  const toIssue = new Map(sumScaled(mine.filter((plan) => !plan.issued).map((plan) => plan.ingredients)).map((entry) => [recipeItemKey(entry), entry.qty]));
  const othersNeed = new Map(sumScaled(others.filter((plan) => !plan.issued).map((plan) => plan.ingredients)).map((entry) => [recipeItemKey(entry), entry.qty]));
  const held = await onHandAt(locationId, need, executor);
  return need
    .map((entry) => {
      const key = recipeItemKey(entry);
      const pending = toIssue.get(key) ?? 0;
      const onHand = roundQuantity(held.get(key) ?? 0);
      const plannedForOthers = roundQuantity(othersNeed.get(key) ?? 0);
      return { ...entry, need: entry.qty, toIssue: roundQuantity(pending), onHand, plannedForOthers, shortage: roundQuantity(Math.max(0, pending - (onHand - plannedForOthers))) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function bufferPercent(executor: Executor): Promise<number> {
  const settings = (await readCateringSettings(executor)) as { productionBufferPercent?: number | null };
  const value = Number(settings.productionBufferPercent ?? 0);
  return Number.isFinite(value) ? Math.min(500, Math.max(0, value)) : 0;
}

/** The prep sheet: dishes summed across the day's sessions, by station (when the branch has stations) or by category. */
async function prepSheet(locationId: string, plans: readonly SessionPlan[], executor: Executor): Promise<DayPlanView["prepSheet"]> {
  const all = plans.flatMap((plan) => plan.dishes.map((dish) => ({ plan, dish })));
  const router = await kitchenRouterAt(locationId, [...new Set(all.map(({ dish }) => dish.productId))], executor);
  const byStation = router.stations.length > 0;
  const groups = new Map<string, PrepGroup>();
  for (const { plan, dish } of all) {
    let key: string;
    let name: string;
    if (byStation) {
      const station = router.stationsOf(dish.productId)[0];
      key = station ? `s:${station.id}` : "s:none";
      name = station ? station.name : "No station";
    } else {
      key = dish.categoryId ? `c:${dish.categoryId}` : "c:none";
      name = dish.categoryName ?? "Uncategorised";
    }
    const group = groups.get(key) ?? { key, name, by: byStation ? ("station" as const) : ("category" as const), dishes: [] };
    groups.set(key, group);
    const dishKey = recipeItemKey(dish);
    let entry = group.dishes.find((candidate) => recipeItemKey(candidate) === dishKey);
    if (!entry) {
      entry = { productId: dish.productId, variantId: dish.variantId, name: dish.name, portions: 0, sessions: [], ingredients: [], hasRecipe: dish.hasRecipe };
      group.dishes.push(entry);
    }
    entry.portions = roundQuantity(entry.portions + dish.portions);
    entry.sessions.push({ sessionId: plan.sessionId, label: `${plan.eventNumber} · ${plan.sessionName}`, portions: dish.portions });
    entry.ingredients = sumScaled([entry.ingredients, dish.ingredients]);
  }
  const sorted = [...groups.values()].sort((a, b) => (a.key.endsWith(":none") ? 1 : b.key.endsWith(":none") ? -1 : a.name.localeCompare(b.name)));
  for (const group of sorted) group.dishes.sort((a, b) => a.name.localeCompare(b.name));
  return { by: byStation ? "station" : "category", groups: sorted };
}

async function locationName(locationId: string, executor: Executor): Promise<string> {
  const [row] = await executor.select({ name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  return row?.name ?? "";
}

/** The production plan of one day at one branch: sessions, prep sheet, ingredients and shortages. */
export async function productionDay(query: { day: string; locationId: string }, actor: CateringActor, executor: Executor = db): Promise<DayPlanView> {
  await assertProductionAvailable();
  assertMayRead(actor);
  if (!isDay(query.day)) throw new ValidationError({ day: ["A day as YYYY-MM-DD"] });
  const locationId = idOrNotFound(query.locationId, "Branch");
  assertBranch(actor, locationId, "Branch");
  const buffer = await bufferPercent(executor);
  const { today } = await businessToday();
  const from = today < query.day ? today : query.day;
  const window = await sessionsIn(locationId, from, query.day, executor);
  const plans = await plansOf(window, buffer, executor);
  const mine = plans.filter((plan) => plan.serveDate === query.day);
  const others = plans.filter((plan) => plan.serveDate !== query.day);
  const ingredients = await forecast(locationId, mine, others, executor);
  return {
    day: query.day,
    location: { id: locationId, name: await locationName(locationId, executor) },
    bufferPercent: buffer,
    sessions: mine,
    prepSheet: await prepSheet(locationId, mine, executor),
    ingredients,
    shortages: ingredients.filter((entry) => entry.shortage > 0),
    problems: [...new Set(mine.flatMap((plan) => plan.problems))],
    can: { plan: mayPlan(actor) },
  };
}

export interface EventProductionPlan {
  eventId: string;
  locationId: string;
  bufferPercent: number;
  sessions: Array<SessionPlan & { forecast: IngredientForecast[]; shortages: IngredientForecast[] }>;
  /**
   * The whole event's ingredients (D-817, the 7 Dec QA): every session's need summed (rice 26.46 + 36.225 = 62.685 kg),
   * against the branch's other events' sessions up to the event's last day.
   */
  forecast: IngredientForecast[];
  shortages: IngredientForecast[];
  can: { plan: boolean };
}

/** An event's sessions with their plans and, each, its forecast against the branch's other sessions up to its day. */
export async function eventProductionPlan(eventId: string, actor: CateringActor, executor: Executor = db): Promise<EventProductionPlan> {
  await assertProductionAvailable();
  assertMayRead(actor);
  const id = idOrNotFound(eventId, "Event");
  const [event] = await executor.select({ id: ctrEvents._id, locationId: ctrEvents.locationId, status: ctrEvents.status }).from(ctrEvents).where(eq(ctrEvents._id, id)).limit(1);
  if (!event) throw new NotFoundError("Event");
  assertBranch(actor, event.locationId, "Event");
  const buffer = await bufferPercent(executor);
  const own = (await executor
    .select(sessionColumns)
    .from(ctrEventSessions)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
    .where(and(eq(ctrEventSessions.eventId, id), ne(ctrEventSessions.status, "cancelled")))
    .orderBy(asc(ctrEventSessions.serveDate), asc(ctrEventSessions.serveAt), asc(ctrEventSessions._id))) as SessionRow[];
  const ownPlans = await plansOf(own, buffer, executor);
  const { today } = await businessToday();
  const last = own.reduce((max, row) => (String(row.serveDate) > max ? String(row.serveDate) : max), today);
  const window = own.length > 0 ? await sessionsIn(event.locationId, today, last, executor) : [];
  const otherRows = window.filter((row) => row.eventId !== id);
  const otherPlans = await plansOf(otherRows, buffer, executor);
  const sessions = [];
  for (const plan of ownPlans) {
    const others = otherPlans.filter((other) => other.serveDate <= plan.serveDate);
    const forecastOf = await forecast(event.locationId, [plan], others, executor);
    sessions.push({ ...plan, forecast: forecastOf, shortages: forecastOf.filter((entry) => entry.shortage > 0) });
  }
  const whole = ownPlans.length > 0 ? await forecast(event.locationId, ownPlans, otherPlans, executor) : [];
  return { eventId: id, locationId: event.locationId, bufferPercent: buffer, sessions, forecast: whole, shortages: whole.filter((entry) => entry.shortage > 0), can: { plan: mayPlan(actor) } };
}

/** One session's plan (a run is made from it); the session must be of an active event at a branch the person works at. */
export async function sessionPlan(sessionId: string, actor: CateringActor, executor: Executor = db): Promise<SessionPlan> {
  const id = idOrNotFound(sessionId, "Session");
  const rows = (await executor
    .select(sessionColumns)
    .from(ctrEventSessions)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
    .where(eq(ctrEventSessions._id, id))
    .limit(1)) as SessionRow[];
  const row = rows[0];
  if (!row) throw new NotFoundError("Session");
  assertBranch(actor, row.locationId, "Session");
  const [plan] = await plansOf([row], await bufferPercent(executor), executor);
  return plan!;
}
