/**
 * BT P Auto Parts (D-777): the vehicle master's and fitment's pure rules, shared by the server, the back office's forms and
 * the till's offline cascade (client-safe: no database, no React). The lists equal the schema's (packages/db/src/schema/
 * auto-parts.ts; a test holds them together).
 */
export const VEHICLE_TYPES = ["motorcycle", "scooter", "car", "suv", "microbus", "pickup", "truck", "bus", "cng", "tractor", "other"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];
export const VEHICLE_FUELS = ["petrol", "octane", "diesel", "cng", "lpg", "hybrid", "electric", "other"] as const;
export type VehicleFuel = (typeof VEHICLE_FUELS)[number];
export const FITMENT_SOURCES = ["manual", "catalogue", "supplier", "oem", "feedback"] as const;
export type FitmentSource = (typeof FITMENT_SOURCES)[number];

export interface VehicleModelInput {
  vehicleType: VehicleType;
  make: string;
  model: string;
  yearFrom: number;
  yearTo?: number | null;
  engine?: string | null;
  engineCc?: number | null;
  fuel?: VehicleFuel | null;
  note?: string | null;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** A vehicle model's problems by field. `thisYear`: the shop's year (a model may start next year, not later). */
export function vehicleModelProblems(input: Partial<VehicleModelInput>, thisYear: number): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  if (!(VEHICLE_TYPES as readonly string[]).includes(String(input.vehicleType))) add("vehicleType", `One of ${VEHICLE_TYPES.join(", ")}`);
  const make = text(input.make);
  const model = text(input.model);
  if (!make) add("make", "Say the make (Yamaha, Toyota, …)");
  else if (make.length > 80) add("make", "At most 80 characters");
  if (!model) add("model", "Say the model (FZ, Corolla, …)");
  else if (model.length > 120) add("model", "At most 120 characters");
  const from = input.yearFrom;
  if (typeof from !== "number" || !Number.isInteger(from) || from < 1900 || from > thisYear + 1) add("yearFrom", `A year from 1900 to ${thisYear + 1}`);
  const to = input.yearTo;
  if (to !== undefined && to !== null) {
    if (typeof to !== "number" || !Number.isInteger(to) || to > 2100) add("yearTo", "A year, or empty while it is still made");
    else if (typeof from === "number" && to < from) add("yearTo", "Not before the first year");
  }
  if (input.engine !== undefined && input.engine !== null && text(input.engine).length > 80) add("engine", "At most 80 characters");
  const cc = input.engineCc;
  if (cc !== undefined && cc !== null && (typeof cc !== "number" || !Number.isInteger(cc) || cc < 1 || cc > 30000)) add("engineCc", "1 to 30,000 cc");
  if (input.fuel !== undefined && input.fuel !== null && !(VEHICLE_FUELS as readonly string[]).includes(String(input.fuel))) add("fuel", `One of ${VEHICLE_FUELS.join(", ")}`);
  if (input.note !== undefined && input.note !== null && text(input.note).length > 500) add("note", "At most 500 characters");
  return problems;
}

/** "Yamaha FZ V3 2019–2023 · 149 cc petrol": how a model reads on a list, a label and an SMS. */
export function vehicleModelLabel(model: { make: string; model: string; yearFrom: number; yearTo?: number | null; engine?: string | null; engineCc?: number | null; fuel?: string | null }, options: { years?: boolean; engine?: boolean } = {}): string {
  const years = options.years === false ? "" : ` ${model.yearFrom}${model.yearTo === model.yearFrom ? "" : `–${model.yearTo ?? ""}`}`;
  const engineParts = options.engine === false ? [] : [model.engine, model.engineCc ? `${model.engineCc} cc` : null, model.fuel].filter(Boolean);
  return `${model.make} ${model.model}${years}${engineParts.length ? ` · ${engineParts.join(" ")}` : ""}`.trim();
}

/** Whether a model was made in a year. */
export function madeIn(model: { yearFrom: number; yearTo?: number | null }, year: number, thisYear: number): boolean {
  return year >= model.yearFrom && year <= (model.yearTo ?? thisYear + 1);
}

/** The years a set of models covers, newest first (an open range runs to next year). */
export function yearsOf(models: ReadonlyArray<{ yearFrom: number; yearTo?: number | null }>, thisYear: number): number[] {
  const years = new Set<number>();
  for (const model of models) {
    const last = Math.min(model.yearTo ?? thisYear + 1, thisYear + 1);
    for (let year = model.yearFrom; year <= last && years.size < 400; year += 1) years.add(year);
  }
  return [...years].sort((a, b) => b - a);
}

const key = (value: string) => value.trim().toLowerCase();

/** The till's snapshot as the offline cascade reads it. */
export interface FitmentSnapshot {
  models: Array<{ id: string; vehicleType: string; make: string; model: string; yearFrom: number; yearTo: number | null; engine: string | null; engineCc: number | null; fuel: string | null }>;
  /** Product id → its fitments: [vehicle model id, verified]. */
  fitments: Record<string, Array<[string, boolean]>>;
}

/** The cascade's next step from a snapshot (pure: the till offline asks this, online the server answers the same). */
export function cascadeStep(
  snapshot: FitmentSnapshot,
  pick: { make?: string | null; model?: string | null; year?: number | null },
  thisYear: number,
): { makes: string[]; models: string[]; years: number[]; vehicleModelIds: string[] } {
  const makes = [...new Map(snapshot.models.map((row) => [key(row.make), row.make])).values()].sort((a, b) => a.localeCompare(b));
  const ofMake = pick.make ? snapshot.models.filter((row) => key(row.make) === key(pick.make!)) : [];
  const models = [...new Map(ofMake.map((row) => [key(row.model), row.model])).values()].sort((a, b) => a.localeCompare(b));
  const ofModel = pick.model ? ofMake.filter((row) => key(row.model) === key(pick.model!)) : [];
  const years = yearsOf(ofModel, thisYear);
  const chosen = pick.year ? ofModel.filter((row) => madeIn(row, pick.year!, thisYear)) : ofModel;
  return { makes, models, years, vehicleModelIds: pick.model ? chosen.map((row) => row.id) : [] };
}

/** The products that fit any of these vehicle models, verified first (pure, for the offline till). */
export function partsFitting(snapshot: FitmentSnapshot, vehicleModelIds: readonly string[]): Array<{ productId: string; verified: boolean }> {
  const wanted = new Set(vehicleModelIds);
  const out: Array<{ productId: string; verified: boolean }> = [];
  for (const [productId, pairs] of Object.entries(snapshot.fitments)) {
    const hits = pairs.filter(([modelId]) => wanted.has(modelId));
    if (hits.length) out.push({ productId, verified: hits.some(([, verified]) => verified) });
  }
  return out.sort((a, b) => Number(b.verified) - Number(a.verified));
}
