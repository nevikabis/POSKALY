import "server-only";

import { asc, count, eq, isNotNull } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { serializeRows } from "@/lib/api/list-query";
import { auditCreate, auditDelete, auditUpdate, type AuditContext } from "@/lib/audit";
import { foreignKeyViolation, pinnedRow, storedId, uniqueViolation } from "@/lib/catalog/db-helpers";
import { assertEditVersion, changedSinceReadError } from "@/lib/catalog/edit-version";
import { MAX_UNIT_DECIMALS } from "@/lib/catalog/unit-rules";
import { db } from "@/lib/pg/client";
import { products, units } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";

/**
 * The unit service: the screens' writer of `units`. A unit's `decimals`
 * decide what a quantity may look like at the till and on a purchase line,
 * so two changes are refused while products use the unit: fewer decimals (a
 * stocked 0.250 kg could no longer be expressed) and deleting it.
 */

export interface UnitInput {
  name?: string;
  symbol?: string;
  decimals?: number;
  isActive?: boolean;
}

export interface UnitRow {
  _id: string;
  name: string;
  symbol: string;
  decimals: number;
  isActive: boolean;
  /** Products that use the unit. */
  productCount: number;
  createdAt?: string;
  updatedAt?: string;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

function readDecimals(value: unknown): number {
  const decimals = Number(value);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_UNIT_DECIMALS) {
    throw new ValidationError({ decimals: [`Decimals must be a whole number from 0 to ${MAX_UNIT_DECIMALS}`] });
  }
  return decimals;
}

function readText(value: unknown, field: "name" | "symbol", max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new ValidationError({ [field]: [field === "name" ? "Unit name is required" : "Unit symbol is required"] });
  if (text.length > max) throw new ValidationError({ [field]: [`At most ${max} characters`] });
  return text;
}

/** A unit's name and symbol are each unique (`units_name_key`, `units_symbol_key`). */
function duplicate(error: unknown): ConflictError | null {
  const index = uniqueViolation(error);
  if (index === null) return null;
  return new ConflictError(index === "units_symbol_key" ? "A unit with this symbol exists" : "A unit with this name exists");
}

const IN_USE = "Products use this unit; change them first";

async function usage(): Promise<Map<string, number>> {
  const rows = await db
    .select({ unitId: products.unitId, count: count() })
    .from(products)
    .where(isNotNull(products.unitId))
    .groupBy(products.unitId);
  return new Map(rows.map((row) => [String(row.unitId), row.count]));
}

/** Whether any product uses the unit. */
async function unitInUse(id: string, executor: Executor = db): Promise<boolean> {
  const [row] = await executor.select({ _id: products._id }).from(products).where(eq(products.unitId, id)).limit(1);
  return Boolean(row);
}

export async function listUnits(filter: { activeOnly?: boolean } = {}): Promise<UnitRow[]> {
  const [rows, counts] = await Promise.all([
    db
      .select()
      .from(units)
      .where(filter.activeOnly ? eq(units.isActive, true) : undefined)
      .orderBy(asc(units.name)),
    usage(),
  ]);
  return serializeRows<UnitRow[]>(rows.map((row) => ({ ...row, productCount: counts.get(row._id) ?? 0 })));
}

export async function getUnit(id: string): Promise<UnitRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Unit");
  const unitId = storedId(id);
  const [row] = await db.select().from(units).where(eq(units._id, unitId)).limit(1);
  if (!row) throw new NotFoundError("Unit");
  const [{ productCount }] = await db.select({ productCount: count() }).from(products).where(eq(products.unitId, unitId));
  return serializeRows<UnitRow>({ ...row, productCount });
}

export async function createUnit(input: UnitInput, audit: AuditContext): Promise<UnitRow> {
  const name = readText(input.name, "name", 50);
  const symbol = readText(input.symbol, "symbol", 10);
  const decimals = readDecimals(input.decimals ?? 0);
  try {
    const now = new Date();
    const [created] = await db
      .insert(units)
      .values({ name, symbol, decimals, isActive: input.isActive ?? true, createdAt: now, updatedAt: now })
      .returning({ _id: units._id });
    await auditCreate(audit, "unit", created._id, { name, symbol, decimals }, name);
    return getUnit(created._id);
  } catch (error) {
    throw duplicate(error) ?? error;
  }
}

/**
 * Applies the fields sent. `expectedVersion` (the `updatedAt`, in ms, the
 * unit dialog read) pins the change: saved by someone else since, it is 412.
 */
export async function updateUnit(
  id: string,
  input: UnitInput,
  audit: AuditContext,
  options: { expectedVersion?: number } = {},
): Promise<UnitRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Unit");
  const unitId = storedId(id);
  const [existing] = await db.select().from(units).where(eq(units._id, unitId)).limit(1);
  if (!existing) throw new NotFoundError("Unit");
  assertEditVersion("unit", existing.updatedAt, options.expectedVersion);

  const set: Partial<typeof units.$inferInsert> = {};
  if (input.name !== undefined) set.name = readText(input.name, "name", 50);
  if (input.symbol !== undefined) set.symbol = readText(input.symbol, "symbol", 10);
  if (input.decimals !== undefined) {
    const decimals = readDecimals(input.decimals);
    if (decimals < existing.decimals && (await unitInUse(unitId))) {
      throw new ConflictError("Products use this unit: its decimals can grow, never shrink");
    }
    set.decimals = decimals;
  }
  if (input.isActive !== undefined) set.isActive = Boolean(input.isActive);

  try {
    const [after] = await db
      .update(units)
      .set({ ...set, updatedAt: new Date() })
      .where(pinnedRow(units._id, units.updatedAt, unitId, options.expectedVersion))
      .returning();
    if (!after) throw options.expectedVersion === undefined ? new NotFoundError("Unit") : changedSinceReadError("unit");
    await auditUpdate(
      audit,
      "unit",
      unitId,
      serializeRows<Record<string, unknown>>(existing),
      serializeRows<Record<string, unknown>>(after),
      after.name,
    );
    return getUnit(unitId);
  } catch (error) {
    throw duplicate(error) ?? error;
  }
}

/**
 * Deletes a unit no product uses; the guard and the delete read one snapshot,
 * in one transaction. A product saved onto the unit in the same instant is
 * caught by the foreign key and gets the same answer.
 */
export async function deleteUnit(id: string, audit: AuditContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Unit");
  const unitId = storedId(id);
  const existing = await withTransaction("unit.delete", async (tx) => {
    const [unit] = await tx.select().from(units).where(eq(units._id, unitId)).limit(1);
    if (!unit) throw new NotFoundError("Unit");
    if (await unitInUse(unitId, tx)) throw new ConflictError(IN_USE);
    try {
      await tx.delete(units).where(eq(units._id, unitId));
    } catch (error) {
      if (foreignKeyViolation(error) !== null) throw new ConflictError(IN_USE);
      throw error;
    }
    return unit;
  });
  await auditDelete(audit, "unit", unitId, { name: existing.name, symbol: existing.symbol }, existing.name);
}
