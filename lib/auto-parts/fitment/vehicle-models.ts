import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { vehicleModels } from "@/lib/pg/schema";
import { isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { clean, failIf, idOrNotFound, requireAny, shopToday, textOrNull, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { vehicleModelLabel, vehicleModelProblems, type VehicleFuel, type VehicleModelInput, type VehicleType } from "./fitment-rules";

/**
 * BT P Auto Parts (D-777): the shop's vehicle master (`vehicle_models`). `products.view` reads, `products.edit` writes (the
 * catalogue's keys: fitment is part of the catalogue). One active model per make + model + first year + engine, any case;
 * archived, never deleted (a fitment, a customer's vehicle or a sale's line may still name it).
 */

export const READ_CATALOGUE = ["products.view", "pos.access"] as const;
export const WRITE_CATALOGUE = ["products.edit"] as const;

export interface VehicleModelView {
  id: string;
  vehicleType: VehicleType;
  make: string;
  model: string;
  yearFrom: number;
  yearTo: number | null;
  engine: string | null;
  engineCc: number | null;
  fuel: VehicleFuel | null;
  note: string | null;
  status: "active" | "archived";
  label: string;
  updatedAt: string;
}

type Row = typeof vehicleModels.$inferSelect;

export function vehicleModelView(row: Row): VehicleModelView {
  return {
    id: row._id,
    vehicleType: row.vehicleType,
    make: row.make,
    model: row.model,
    yearFrom: row.yearFrom,
    yearTo: row.yearTo ?? null,
    engine: row.engine ?? null,
    engineCc: row.engineCc ?? null,
    fuel: row.fuel ?? null,
    note: row.note ?? null,
    status: row.status,
    label: vehicleModelLabel(row),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface VehicleModelQuery {
  q?: string;
  make?: string;
  model?: string;
  year?: number;
  vehicleType?: string;
  status?: "active" | "archived";
  limit?: number;
}

export async function findVehicleModels(query: VehicleModelQuery, viewer: AutoPartsViewer): Promise<VehicleModelView[]> {
  requireAny(viewer, READ_CATALOGUE);
  const where: SQL[] = [eq(vehicleModels.status, query.status ?? "active")];
  const q = clean(query.q);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
    where.push(or(ilike(vehicleModels.make, like), ilike(vehicleModels.model, like), ilike(vehicleModels.engine, like)) as SQL);
  }
  if (clean(query.make)) where.push(sql`lower(${vehicleModels.make}) = ${clean(query.make).toLowerCase()}`);
  if (clean(query.model)) where.push(sql`lower(${vehicleModels.model}) = ${clean(query.model).toLowerCase()}`);
  if (typeof query.year === "number") where.push(sql`${vehicleModels.yearFrom} <= ${query.year} and coalesce(${vehicleModels.yearTo}, 2100) >= ${query.year}`);
  if (clean(query.vehicleType)) where.push(eq(vehicleModels.vehicleType, clean(query.vehicleType) as Row["vehicleType"]));
  const rows = await db
    .select()
    .from(vehicleModels)
    .where(and(...where))
    .orderBy(asc(sql`lower(${vehicleModels.make})`), asc(sql`lower(${vehicleModels.model})`), asc(vehicleModels.yearFrom))
    .limit(Math.min(Math.max(query.limit ?? 500, 1), 2000));
  return rows.map(vehicleModelView);
}

export async function readVehicleModel(id: string, viewer: AutoPartsViewer): Promise<VehicleModelView> {
  requireAny(viewer, READ_CATALOGUE);
  const [row] = await db.select().from(vehicleModels).where(eq(vehicleModels._id, idOrNotFound(id, "Vehicle model not found"))).limit(1);
  if (!row) throw new NotFoundError("Vehicle model not found");
  return vehicleModelView(row);
}

function valuesOf(input: VehicleModelInput) {
  return {
    vehicleType: input.vehicleType,
    make: clean(input.make),
    model: clean(input.model),
    yearFrom: input.yearFrom,
    yearTo: input.yearTo ?? null,
    engine: textOrNull(input.engine),
    engineCc: input.engineCc ?? null,
    fuel: input.fuel ?? null,
    note: textOrNull(input.note),
  };
}

const DUPLICATE = { make: ["This make, model, first year and engine is already in the list"] };

/** Add a model (`id` absent) or change one; archived models are changed only by `setVehicleModelStatus`. */
export async function saveVehicleModel(id: string | null, input: VehicleModelInput, viewer: AutoPartsViewer): Promise<VehicleModelView> {
  requireAny(viewer, WRITE_CATALOGUE);
  const thisYear = Number((await shopToday()).slice(0, 4));
  failIf(vehicleModelProblems(input, thisYear));
  const values = valuesOf(input);
  try {
    if (!id) {
      const [row] = await db.insert(vehicleModels).values({ _id: newId(), ...values }).returning();
      return vehicleModelView(row!);
    }
    const [row] = await db
      .update(vehicleModels)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(vehicleModels._id, idOrNotFound(id, "Vehicle model not found")))
      .returning();
    if (!row) throw new NotFoundError("Vehicle model not found");
    return vehicleModelView(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError(DUPLICATE);
    throw error;
  }
}

export async function setVehicleModelStatus(id: string, status: "active" | "archived", viewer: AutoPartsViewer): Promise<VehicleModelView> {
  requireAny(viewer, WRITE_CATALOGUE);
  try {
    const [row] = await db
      .update(vehicleModels)
      .set({ status, updatedAt: new Date() })
      .where(eq(vehicleModels._id, idOrNotFound(id, "Vehicle model not found")))
      .returning();
    if (!row) throw new NotFoundError("Vehicle model not found");
    return vehicleModelView(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError(DUPLICATE);
    throw error;
  }
}
