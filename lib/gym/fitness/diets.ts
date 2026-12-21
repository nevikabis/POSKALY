import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, gymDietPlans, type GymMealJson, type GymPlanStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError } from "../../api/errors";
import { actorId, clean, failIf, idOrNotFound, isDay, numberIn, problemsBag, READ_GYM, requireAny, shopToday, textOrNull, WRITE_FITNESS, type GymViewer } from "../gym-access";

/**
 * BT G Gym & Club (D-779, 09 row 4): a member's diet plan: a daily calorie and protein target and the meals (a time, a label,
 * what to eat, its calories). A new plan may end the active one (kept, `ended`): the ended plans are the history.
 */

export const MAX_MEALS = 12;

export interface DietPlanView {
  id: string;
  customerId: string;
  name: string;
  caloriesTarget: number | null;
  proteinGrams: number | null;
  startsOn: string;
  endsOn: string | null;
  meals: GymMealJson[];
  /** The meals' calories added up (meals without calories counted as 0). */
  mealCalories: number;
  note: string | null;
  status: GymPlanStatus;
}

function view(row: typeof gymDietPlans.$inferSelect): DietPlanView {
  const meals = row.meals ?? [];
  return {
    id: row._id,
    customerId: row.customerId,
    name: row.name,
    caloriesTarget: row.caloriesTarget ?? null,
    proteinGrams: row.proteinGrams ?? null,
    startsOn: row.startsOn,
    endsOn: row.endsOn ?? null,
    meals,
    mealCalories: meals.reduce((sum, meal) => sum + (meal.calories ?? 0), 0),
    note: row.note ?? null,
    status: row.status,
  };
}

export async function dietPlansOf(customerId: string, viewer: GymViewer): Promise<DietPlanView[]> {
  requireAny(viewer, READ_GYM);
  const rows = await db.select().from(gymDietPlans).where(eq(gymDietPlans.customerId, idOrNotFound(customerId, "Customer"))).orderBy(asc(gymDietPlans.status), desc(gymDietPlans.startsOn));
  return rows.map(view);
}

export interface DietPlanInput {
  customerId?: string;
  name: string;
  caloriesTarget?: number | null;
  proteinGrams?: number | null;
  startsOn?: string | null;
  endsOn?: string | null;
  note?: string | null;
  replaceActive?: boolean;
  meals: Array<{ time?: string | null; label: string; items: string; calories?: number | null }>;
}

export async function saveDietPlan(id: string | null, input: DietPlanInput, viewer: GymViewer): Promise<DietPlanView> {
  requireAny(viewer, WRITE_FITNESS);
  const { problems, add } = problemsBag();
  const name = clean(input.name).slice(0, 160);
  if (!name) add("name", "A name");
  const caloriesTarget = numberIn(input.caloriesTarget, "caloriesTarget", { min: 300, max: 10_000 }, add);
  const proteinGrams = numberIn(input.proteinGrams, "proteinGrams", { min: 0, max: 1000 }, add);
  if (input.startsOn && !isDay(input.startsOn)) add("startsOn", "A day as YYYY-MM-DD");
  if (input.endsOn && !isDay(input.endsOn)) add("endsOn", "A day as YYYY-MM-DD");
  const list = Array.isArray(input.meals) ? input.meals : [];
  if (list.length > MAX_MEALS) add("meals", `At most ${MAX_MEALS} meals`);
  const meals: GymMealJson[] = list.slice(0, MAX_MEALS).map((meal, index) => {
    const label = clean(meal.label).slice(0, 60);
    const items = clean(meal.items).slice(0, 500);
    if (!label) add(`meals.${index}.label`, "Name the meal");
    if (!items) add(`meals.${index}.items`, "What to eat");
    const time = clean(meal.time).slice(0, 5);
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) add(`meals.${index}.time`, "A time as HH:MM");
    const calories = numberIn(meal.calories, `meals.${index}.calories`, { min: 0, max: 5000 }, add);
    return { time: time || null, label, items, calories: calories === null ? null : Math.round(calories) };
  });
  const customerId = id ? null : idOrNotFound(input.customerId, "Customer");
  failIf(problems);
  const today = await shopToday();
  const fields = { name, caloriesTarget: caloriesTarget === null ? null : Math.round(caloriesTarget), proteinGrams: proteinGrams === null ? null : Math.round(proteinGrams), endsOn: input.endsOn || null, meals, note: textOrNull(input.note, 1000) };
  const planId = await withTransaction("gym.diets.save", async (tx) => {
    if (id) {
      const [row] = await tx.update(gymDietPlans).set({ ...fields, ...(input.startsOn ? { startsOn: input.startsOn } : {}), updatedAt: new Date() }).where(eq(gymDietPlans._id, idOrNotFound(id, "Diet plan"))).returning({ id: gymDietPlans._id });
      if (!row) throw new NotFoundError("Diet plan");
      return row.id;
    }
    const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId!)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    if (input.replaceActive) await tx.update(gymDietPlans).set({ status: "ended", endsOn: sql`greatest(${gymDietPlans.startsOn}, ${today}::date)`, updatedAt: new Date() }).where(and(eq(gymDietPlans.customerId, customerId!), eq(gymDietPlans.status, "active")));
    const [row] = await tx.insert(gymDietPlans).values({ customerId: customerId!, startsOn: input.startsOn || today, byUserId: actorId(viewer), ...fields }).returning({ id: gymDietPlans._id });
    return row!.id;
  });
  const [row] = await db.select().from(gymDietPlans).where(eq(gymDietPlans._id, planId)).limit(1);
  return view(row!);
}

export async function endDietPlan(id: string, viewer: GymViewer): Promise<DietPlanView> {
  requireAny(viewer, WRITE_FITNESS);
  const today = await shopToday();
  const [row] = await db
    .update(gymDietPlans)
    .set({ status: "ended", endsOn: sql`greatest(${gymDietPlans.startsOn}, ${today}::date)`, updatedAt: new Date() })
    .where(and(eq(gymDietPlans._id, idOrNotFound(id, "Diet plan")), eq(gymDietPlans.status, "active")))
    .returning();
  if (!row) throw new NotFoundError("Diet plan");
  return view(row);
}
