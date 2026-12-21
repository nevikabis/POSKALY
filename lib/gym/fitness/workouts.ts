import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, gymWorkoutExercises, gymWorkoutPlans, users as staff, type GymPlanStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError } from "../../api/errors";
import { clean, failIf, idOrNotFound, isDay, numberIn, optionalId, problemsBag, READ_GYM, requireAny, shopToday, textOrNull, WRITE_FITNESS, type GymViewer } from "../gym-access";

/**
 * BT G Gym & Club (D-779, 09 row 4): a member's workout plans: a name, a goal, the trainer, its days, and per day the exercises
 * with sets, reps (a number or a range: "8-12"), weight and rest. Saving a plan replaces its exercises whole (one
 * transaction). A plan ends (kept, `ended`) when a new one takes over or the trainer closes it: the ended plans are the
 * member's workout history.
 */

export const MAX_EXERCISES = 120;

export interface ExerciseView {
  id: string;
  dayLabel: string;
  position: number;
  exercise: string;
  sets: number;
  reps: string;
  weightKg: number | null;
  restSeconds: number | null;
  note: string | null;
}

export interface WorkoutPlanView {
  id: string;
  customerId: string;
  name: string;
  goal: string | null;
  trainer: { id: string; name: string } | null;
  startsOn: string;
  endsOn: string | null;
  note: string | null;
  status: GymPlanStatus;
  exercises: ExerciseView[];
}

async function viewsOf(plans: ReadonlyArray<typeof gymWorkoutPlans.$inferSelect>): Promise<WorkoutPlanView[]> {
  if (plans.length === 0) return [];
  const exercises = await db.select().from(gymWorkoutExercises).where(inArray(gymWorkoutExercises.planId, plans.map((plan) => plan._id))).orderBy(asc(gymWorkoutExercises.dayLabel), asc(gymWorkoutExercises.position));
  const trainerIds = [...new Set(plans.map((plan) => plan.trainerId).filter((id): id is string => Boolean(id)))];
  const trainers = new Map((trainerIds.length ? await db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, trainerIds)) : []).map((row) => [row.id, row.name ?? "Trainer"]));
  return plans.map((plan) => ({
    id: plan._id,
    customerId: plan.customerId,
    name: plan.name,
    goal: plan.goal ?? null,
    trainer: plan.trainerId ? { id: plan.trainerId, name: trainers.get(plan.trainerId) ?? "Trainer" } : null,
    startsOn: plan.startsOn,
    endsOn: plan.endsOn ?? null,
    note: plan.note ?? null,
    status: plan.status,
    exercises: exercises
      .filter((row) => row.planId === plan._id)
      .map((row) => ({ id: row._id, dayLabel: row.dayLabel, position: row.position, exercise: row.exercise, sets: row.sets, reps: row.reps, weightKg: row.weightKg === null ? null : Number(row.weightKg), restSeconds: row.restSeconds ?? null, note: row.note ?? null })),
  }));
}

export async function workoutPlansOf(customerId: string, viewer: GymViewer): Promise<WorkoutPlanView[]> {
  requireAny(viewer, READ_GYM);
  const rows = await db.select().from(gymWorkoutPlans).where(eq(gymWorkoutPlans.customerId, idOrNotFound(customerId, "Customer"))).orderBy(asc(gymWorkoutPlans.status), desc(gymWorkoutPlans.startsOn));
  return viewsOf(rows);
}

export interface WorkoutPlanInput {
  customerId?: string;
  name: string;
  goal?: string | null;
  trainerId?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  note?: string | null;
  /** End the member's other active plans (a new plan takes over). */
  replaceActive?: boolean;
  exercises: Array<{ dayLabel: string; exercise: string; sets: number; reps: string; weightKg?: number | string | null; restSeconds?: number | null; note?: string | null }>;
}

/** Create (`id` null: needs `customerId`) or replace a workout plan with its exercises. */
export async function saveWorkoutPlan(id: string | null, input: WorkoutPlanInput, viewer: GymViewer): Promise<WorkoutPlanView> {
  requireAny(viewer, WRITE_FITNESS);
  const { problems, add } = problemsBag();
  const name = clean(input.name).slice(0, 160);
  if (!name) add("name", "A name");
  const trainerId = optionalId(input.trainerId, "trainerId", add);
  if (input.startsOn && !isDay(input.startsOn)) add("startsOn", "A day as YYYY-MM-DD");
  if (input.endsOn && !isDay(input.endsOn)) add("endsOn", "A day as YYYY-MM-DD");
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) add("endsOn", "On or after the start");
  const list = Array.isArray(input.exercises) ? input.exercises : [];
  if (list.length > MAX_EXERCISES) add("exercises", `At most ${MAX_EXERCISES} exercises`);
  const exercises = list.slice(0, MAX_EXERCISES).map((entry, index) => {
    const dayLabel = clean(entry.dayLabel).slice(0, 40) || "Day 1";
    const exercise = clean(entry.exercise).slice(0, 160);
    if (!exercise) add(`exercises.${index}.exercise`, "Name the exercise");
    const sets = numberIn(entry.sets, `exercises.${index}.sets`, { min: 1, max: 50 }, add) ?? 1;
    const reps = clean(entry.reps).slice(0, 40);
    if (!/^\d{1,3}(\s*[-–]\s*\d{1,3})?(\s*(s|sec|min|m))?$/i.test(reps)) add(`exercises.${index}.reps`, "Reps as 10, 8-12 or 30 s");
    const weightKg = numberIn(entry.weightKg, `exercises.${index}.weightKg`, { min: 0, max: 1000 }, add);
    const restSeconds = numberIn(entry.restSeconds, `exercises.${index}.restSeconds`, { min: 0, max: 3600 }, add);
    return { dayLabel, position: index, exercise, sets: Math.round(sets), reps, weightKg, restSeconds: restSeconds === null ? null : Math.round(restSeconds), note: textOrNull(entry.note, 300) };
  });
  const customerId = id ? null : idOrNotFound(input.customerId, "Customer");
  failIf(problems);
  const today = await shopToday();
  const planId = await withTransaction("gym.workouts.save", async (tx) => {
    let target = id ? idOrNotFound(id, "Workout plan") : null;
    let owner = customerId;
    if (target) {
      const [plan] = await tx.select({ id: gymWorkoutPlans._id, customerId: gymWorkoutPlans.customerId }).from(gymWorkoutPlans).where(eq(gymWorkoutPlans._id, target)).for("update").limit(1);
      if (!plan) throw new NotFoundError("Workout plan");
      owner = plan.customerId;
      await tx
        .update(gymWorkoutPlans)
        .set({ name, goal: textOrNull(input.goal, 300), trainerId, ...(input.startsOn ? { startsOn: input.startsOn } : {}), endsOn: input.endsOn || null, note: textOrNull(input.note, 1000), updatedAt: new Date() })
        .where(eq(gymWorkoutPlans._id, target));
      await tx.delete(gymWorkoutExercises).where(eq(gymWorkoutExercises.planId, target));
    } else {
      const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, owner!)).limit(1);
      if (!customer) throw new NotFoundError("Customer");
      if (input.replaceActive) await tx.update(gymWorkoutPlans).set({ status: "ended", endsOn: sql`greatest(${gymWorkoutPlans.startsOn}, ${today}::date)`, updatedAt: new Date() }).where(and(eq(gymWorkoutPlans.customerId, owner!), eq(gymWorkoutPlans.status, "active")));
      const [plan] = await tx
        .insert(gymWorkoutPlans)
        .values({ customerId: owner!, name, goal: textOrNull(input.goal, 300), trainerId, startsOn: input.startsOn || today, endsOn: input.endsOn || null, note: textOrNull(input.note, 1000) })
        .returning({ id: gymWorkoutPlans._id });
      target = plan!.id;
    }
    if (exercises.length > 0) await tx.insert(gymWorkoutExercises).values(exercises.map((entry) => ({ planId: target!, ...entry })));
    return target!;
  });
  const [row] = await db.select().from(gymWorkoutPlans).where(eq(gymWorkoutPlans._id, planId)).limit(1);
  return (await viewsOf([row!]))[0]!;
}

export async function endWorkoutPlan(id: string, viewer: GymViewer): Promise<WorkoutPlanView> {
  requireAny(viewer, WRITE_FITNESS);
  const today = await shopToday();
  const [row] = await db.update(gymWorkoutPlans).set({ status: "ended", endsOn: sql`greatest(${gymWorkoutPlans.startsOn}, ${today}::date)`, updatedAt: new Date() }).where(and(eq(gymWorkoutPlans._id, idOrNotFound(id, "Workout plan")), eq(gymWorkoutPlans.status, "active"))).returning();
  if (!row) throw new NotFoundError("Workout plan");
  return (await viewsOf([row]))[0]!;
}
