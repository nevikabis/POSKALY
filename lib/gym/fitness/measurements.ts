import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, gymMeasurements } from "@/lib/pg/schema";
import { NotFoundError } from "../../api/errors";
import { actorId, failIf, idOrNotFound, isDay, numberIn, problemsBag, READ_GYM, requireAny, shopToday, textOrNull, WRITE_FITNESS, type GymViewer } from "../gym-access";
import { bmiCategory, bmiOf, progressOf, type BmiCategory, type ProgressSummary } from "./body-rules";

/**
 * BT G Gym & Club (D-779, 09 row 4): a member's body measurements: weight, height, BMI (worked out, body-rules.ts), body fat,
 * chest, waist, hip, arm and thigh, and progress photos (uploaded files' addresses). A wrong entry is removed (kept as
 * `removed`, out of the chart). The progress chart reads every kept row: each field's series, first, latest and change.
 */

export interface MeasurementView {
  id: string;
  customerId: string;
  measuredOn: string;
  weightKg: number | null;
  heightCm: number | null;
  bmi: number | null;
  bmiCategory: BmiCategory | null;
  bodyFatPercent: number | null;
  chestCm: number | null;
  waistCm: number | null;
  hipCm: number | null;
  armCm: number | null;
  thighCm: number | null;
  photoUrls: string[];
  note: string | null;
}

const n = (value: number | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));

function view(row: typeof gymMeasurements.$inferSelect): MeasurementView {
  const bmi = n(row.bmi);
  return {
    id: row._id,
    customerId: row.customerId,
    measuredOn: row.measuredOn,
    weightKg: n(row.weightKg),
    heightCm: n(row.heightCm),
    bmi,
    bmiCategory: bmiCategory(bmi),
    bodyFatPercent: n(row.bodyFatPercent),
    chestCm: n(row.chestCm),
    waistCm: n(row.waistCm),
    hipCm: n(row.hipCm),
    armCm: n(row.armCm),
    thighCm: n(row.thighCm),
    photoUrls: row.photoUrls ?? [],
    note: row.note ?? null,
  };
}

export interface MeasurementInput {
  measuredOn?: string | null;
  weightKg?: number | string | null;
  heightCm?: number | string | null;
  bodyFatPercent?: number | string | null;
  chestCm?: number | string | null;
  waistCm?: number | string | null;
  hipCm?: number | string | null;
  armCm?: number | string | null;
  thighCm?: number | string | null;
  photoUrls?: string[];
  note?: string | null;
}

/** Record a measurement (height carried from the last one when not given, so BMI follows the weight). */
export async function recordMeasurement(customerId: string, input: MeasurementInput, viewer: GymViewer): Promise<MeasurementView> {
  requireAny(viewer, WRITE_FITNESS);
  const id = idOrNotFound(customerId, "Customer");
  const { problems, add } = problemsBag();
  if (input.measuredOn && !isDay(input.measuredOn)) add("measuredOn", "A day as YYYY-MM-DD");
  const weightKg = numberIn(input.weightKg, "weightKg", { min: 1, max: 500 }, add);
  let heightCm = numberIn(input.heightCm, "heightCm", { min: 30, max: 300 }, add);
  const bodyFatPercent = numberIn(input.bodyFatPercent, "bodyFatPercent", { min: 1, max: 80 }, add);
  const girth = (field: "chestCm" | "waistCm" | "hipCm" | "armCm" | "thighCm") => numberIn(input[field], field, { min: 5, max: 300 }, add);
  const values = { chestCm: girth("chestCm"), waistCm: girth("waistCm"), hipCm: girth("hipCm"), armCm: girth("armCm"), thighCm: girth("thighCm") };
  const photoUrls = (input.photoUrls ?? []).filter((url) => typeof url === "string" && /^(https?:\/\/|\/)/.test(url)).slice(0, 8);
  if ((input.photoUrls ?? []).length !== photoUrls.length && (input.photoUrls ?? []).length <= 8) add("photoUrls", "Uploaded photos' addresses");
  if (weightKg === null && heightCm === null && bodyFatPercent === null && Object.values(values).every((value) => value === null) && photoUrls.length === 0) add("weightKg", "Measure at least one thing");
  failIf(problems);
  const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, id)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  if (heightCm === null) {
    const [last] = await db.select({ heightCm: gymMeasurements.heightCm }).from(gymMeasurements).where(and(eq(gymMeasurements.customerId, id), eq(gymMeasurements.status, "active"))).orderBy(desc(gymMeasurements.measuredOn), desc(gymMeasurements.createdAt)).limit(1);
    heightCm = n(last?.heightCm);
  }
  const [row] = await db
    .insert(gymMeasurements)
    .values({ customerId: id, measuredOn: input.measuredOn || (await shopToday()), weightKg, heightCm, bmi: bmiOf(weightKg, heightCm), bodyFatPercent, ...values, photoUrls, note: textOrNull(input.note, 500), byUserId: actorId(viewer) })
    .returning();
  return view(row!);
}

export async function removeMeasurement(id: string, viewer: GymViewer): Promise<{ id: string }> {
  requireAny(viewer, WRITE_FITNESS);
  const [row] = await db.update(gymMeasurements).set({ status: "removed", updatedAt: new Date() }).where(eq(gymMeasurements._id, idOrNotFound(id, "Measurement"))).returning({ id: gymMeasurements._id });
  if (!row) throw new NotFoundError("Measurement");
  return row;
}

/** A customer's measurements (newest first) and the progress chart's series. */
export async function measurementsOf(customerId: string, viewer: GymViewer): Promise<{ measurements: MeasurementView[]; progress: ProgressSummary[] }> {
  requireAny(viewer, READ_GYM);
  const id = idOrNotFound(customerId, "Customer");
  const rows = await db.select().from(gymMeasurements).where(and(eq(gymMeasurements.customerId, id), eq(gymMeasurements.status, "active"))).orderBy(asc(gymMeasurements.measuredOn), asc(gymMeasurements.createdAt));
  const measurements = rows.map(view);
  return {
    measurements: [...measurements].reverse(),
    progress: progressOf(measurements.map((row) => ({ measuredOn: row.measuredOn, weightKg: row.weightKg, bmi: row.bmi, bodyFatPercent: row.bodyFatPercent, waistCm: row.waistCm, chestCm: row.chestCm, hipCm: row.hipCm, armCm: row.armCm, thighCm: row.thighCm }))),
  };
}
