import { and, asc, count, eq, ilike, inArray, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { medicineGenerics, medicineIngredients } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { genericNameKey, type MedicineGenericStatus } from "@/lib/pg/vocab/products/medicines";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { escapeLike, uniqueViolation } from "../catalog/db-helpers";
import { isValidId } from "../ids";

/**
 * BT T1 Pharmacy (D-757): the shop's generic index. A generic is one active ingredient, named once (its name's key:
 * trimmed, single spaces, any case); renamed or archived, never deleted. An archived generic stays on the medicines that
 * name it and is offered for no new one. Who may: `products.view` reads, `products.edit` writes (the contracts say).
 */

export const MAX_GENERIC_NAME = 120;

export interface GenericView {
  id: string;
  name: string;
  status: MedicineGenericStatus;
  /** The products whose medicine names it. */
  productCount: number;
  updatedAt: string;
}

export interface GenericListQuery {
  search?: string | null;
  status?: MedicineGenericStatus | "all" | null;
  limit?: number | null;
}

const NAME_TAKEN = "A generic of that name is in the index already";

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

/** The name as it is kept: trimmed, single spaces; refused empty or too long. */
export function cleanGenericName(raw: unknown, field = "name"): string {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!name) problem(field, "Enter the generic's name");
  if (name.length > MAX_GENERIC_NAME) problem(field, `At most ${MAX_GENERIC_NAME} characters`);
  return name;
}

async function productCounts(ids: readonly string[], executor: Executor): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ genericId: medicineIngredients.genericId, products: count() })
    .from(medicineIngredients)
    .where(inArray(medicineIngredients.genericId, [...ids]))
    .groupBy(medicineIngredients.genericId);
  return new Map(rows.map((row) => [row.genericId, Number(row.products)]));
}

type GenericRow = typeof medicineGenerics.$inferSelect;

function viewOf(row: GenericRow, counts: Map<string, number>): GenericView {
  return { id: row._id, name: row.name, status: row.status, productCount: counts.get(row._id) ?? 0, updatedAt: row.updatedAt.toISOString() };
}

export async function listGenerics(query: GenericListQuery = {}): Promise<{ items: GenericView[] }> {
  const conditions: SQL[] = [];
  const status = query.status ?? "active";
  if (status !== "all") conditions.push(eq(medicineGenerics.status, status));
  const search = query.search?.trim();
  if (search) conditions.push(ilike(medicineGenerics.name, `%${escapeLike(search)}%`));
  const limit = Math.min(Math.max(1, query.limit ?? 200), 500);
  const rows = await db
    .select()
    .from(medicineGenerics)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(medicineGenerics.nameKey))
    .limit(limit);
  const counts = await productCounts(
    rows.map((row) => row._id),
    db,
  );
  return { items: rows.map((row) => viewOf(row, counts)) };
}

export async function getGeneric(id: string, executor: Executor = db): Promise<GenericView> {
  if (!isValidId(id)) throw new NotFoundError("Generic");
  const [row] = await executor.select().from(medicineGenerics).where(eq(medicineGenerics._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Generic");
  return viewOf(row, await productCounts([row._id], executor));
}

export async function createGeneric(input: { name?: unknown }): Promise<GenericView> {
  const name = cleanGenericName(input?.name);
  try {
    const [row] = await db.insert(medicineGenerics).values({ name, nameKey: genericNameKey(name) }).returning();
    return viewOf(row!, new Map());
  } catch (error) {
    if (uniqueViolation(error) === "medicine_generics_name_key") throw new ConflictError(NAME_TAKEN);
    throw error;
  }
}

export async function updateGeneric(id: string, input: { name?: unknown; status?: unknown }): Promise<GenericView> {
  if (!isValidId(id)) throw new NotFoundError("Generic");
  const changes: Partial<typeof medicineGenerics.$inferInsert> = {};
  if (input?.name !== undefined) {
    const name = cleanGenericName(input.name);
    changes.name = name;
    changes.nameKey = genericNameKey(name);
  }
  if (input?.status !== undefined) {
    if (input.status !== "active" && input.status !== "archived") problem("status", "Active or archived");
    changes.status = input.status;
  }
  if (Object.keys(changes).length === 0) return getGeneric(id);
  try {
    const [row] = await db.update(medicineGenerics).set(changes).where(eq(medicineGenerics._id, id.toLowerCase())).returning({ _id: medicineGenerics._id });
    if (!row) throw new NotFoundError("Generic");
  } catch (error) {
    if (uniqueViolation(error) === "medicine_generics_name_key") throw new ConflictError(NAME_TAKEN);
    throw error;
  }
  return getGeneric(id);
}

/**
 * The generic of this name, made when the index has none (the medicine editor types one in). An archived one of the
 * name is refused: the owner archived it on purpose.
 */
export async function genericOfName(raw: unknown, field: string, executor: Executor): Promise<{ id: string; status: MedicineGenericStatus }> {
  const name = cleanGenericName(raw, field);
  const key = genericNameKey(name);
  const inserted = await executor
    .insert(medicineGenerics)
    .values({ name, nameKey: key })
    .onConflictDoNothing({ target: [medicineGenerics.nameKey] })
    .returning({ _id: medicineGenerics._id });
  if (inserted[0]) return { id: inserted[0]._id, status: "active" };
  const [found] = await executor.select({ _id: medicineGenerics._id, status: medicineGenerics.status }).from(medicineGenerics).where(eq(medicineGenerics.nameKey, key)).limit(1);
  if (!found) problem(field, "Enter the generic's name again");
  return { id: found._id, status: found.status };
}
