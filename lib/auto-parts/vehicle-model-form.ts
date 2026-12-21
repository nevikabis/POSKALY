import { VEHICLE_FUELS, type VehicleModel, VEHICLE_TYPES } from "./auto-parts-api";

/**
 * POS-107 3C: the form that adds or changes a vehicle model (a make, a model and the years it was made), apart from the dialog so
 * its rules can be tested. The vehicle's type is never filled in for the person: a Corolla saved as a motorcycle is a wrong fit
 * at the till for ever, so the form cannot be sent until a type is chosen.
 */

export type VehicleType = (typeof VEHICLE_TYPES)[number];

/** The order the types are offered in: what a parts counter sells for most often first. */
export const VEHICLE_TYPE_ORDER: readonly VehicleType[] = ["car", "suv", "pickup", "microbus", "truck", "bus", "motorcycle", "scooter", "cng", "tractor", "other"];

export interface ModelDraft {
  id: string | null;
  /** Empty until the person chooses: there is no default type. */
  vehicleType: VehicleType | "";
  make: string;
  model: string;
  yearFrom: string;
  yearTo: string;
  engine: string;
  engineCc: string;
  fuel: string;
}

export const blankModel = (): ModelDraft => ({ id: null, vehicleType: "", make: "", model: "", yearFrom: "", yearTo: "", engine: "", engineCc: "", fuel: "" });

export const draftOfModel = (row: VehicleModel): ModelDraft => ({
  id: row.id,
  vehicleType: row.vehicleType as VehicleType,
  make: row.make,
  model: row.model,
  yearFrom: String(row.yearFrom),
  yearTo: row.yearTo ? String(row.yearTo) : "",
  engine: row.engine ?? "",
  engineCc: row.engineCc ? String(row.engineCc) : "",
  fuel: row.fuel ?? "",
});

export type ModelProblem = "type" | "make" | "model" | "yearFrom" | "yearTo";

const isYear = (value: string) => /^\d{4}$/.test(value);

/** What is still missing or wrong, in the order the form asks; empty when it can be sent. */
export function modelProblems(draft: ModelDraft): ModelProblem[] {
  const problems: ModelProblem[] = [];
  if (!draft.vehicleType || !(VEHICLE_TYPES as readonly string[]).includes(draft.vehicleType)) problems.push("type");
  if (!draft.make.trim()) problems.push("make");
  if (!draft.model.trim()) problems.push("model");
  if (!isYear(draft.yearFrom)) problems.push("yearFrom");
  if (draft.yearTo !== "" && (!isYear(draft.yearTo) || (isYear(draft.yearFrom) && Number(draft.yearTo) < Number(draft.yearFrom)))) problems.push("yearTo");
  return problems;
}

/** What the server is sent, or null while the form has a problem. */
export function modelBodyOf(draft: ModelDraft) {
  if (modelProblems(draft).length > 0 || draft.vehicleType === "") return null;
  const fuel = (VEHICLE_FUELS as readonly string[]).includes(draft.fuel) ? draft.fuel : null;
  return {
    vehicleType: draft.vehicleType,
    make: draft.make.trim(),
    model: draft.model.trim(),
    yearFrom: Number(draft.yearFrom),
    yearTo: draft.yearTo ? Number(draft.yearTo) : null,
    engine: draft.engine.trim() || null,
    engineCc: draft.engineCc ? Number(draft.engineCc) : null,
    fuel,
  };
}

/** The makes already in the list, once each, for the Make field to suggest. */
export function makesOf(models: readonly Pick<VehicleModel, "make">[]): string[] {
  return [...new Set(models.map((row) => row.make.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
