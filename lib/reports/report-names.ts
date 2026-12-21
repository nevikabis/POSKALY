import "server-only";
import { isValidId } from "@/lib/ids";

import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { brands, categories, customers, locations, registers, suppliers, users } from "@/lib/pg/schema";

/**
 * Names for the ids a report grouped by, one query per kind. A report
 * groups first and names after, so a name change never splits a row and
 * a big period never joins every document.
 */

/** The ids worth asking for: present, once each, 24-hex. */
const valid = (ids: Iterable<unknown>) =>
  [...new Set([...ids].filter((id) => id !== null && id !== undefined).map((id) => String(id).toLowerCase()))].filter((id) => isValidId(id));

async function namesBy<T extends { _id: string }>(ids: Iterable<unknown>, read: (ids: string[]) => Promise<T[]>, label: (row: T) => string): Promise<Map<string, string>> {
  const wanted = valid(ids);
  if (wanted.length === 0) return new Map();
  return new Map((await read(wanted)).map((row) => [String(row._id), label(row)]));
}

export function userNames(ids: Iterable<unknown>) {
  return namesBy(
    ids,
    (wanted) => getDb().select({ _id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, wanted)),
    (row) => row.name || row.email || "",
  );
}

export function registerNames(ids: Iterable<unknown>) {
  return namesBy(ids, (wanted) => getDb().select({ _id: registers._id, name: registers.name }).from(registers).where(inArray(registers._id, wanted)), (row) => row.name ?? "");
}

export function locationNames(ids: Iterable<unknown>) {
  return namesBy(ids, (wanted) => getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, wanted)), (row) => row.name ?? "");
}

export function categoryNames(ids: Iterable<unknown>) {
  return namesBy(ids, (wanted) => getDb().select({ _id: categories._id, name: categories.name }).from(categories).where(inArray(categories._id, wanted)), (row) => row.name ?? "");
}

export function brandNames(ids: Iterable<unknown>) {
  return namesBy(ids, (wanted) => getDb().select({ _id: brands._id, name: brands.name }).from(brands).where(inArray(brands._id, wanted)), (row) => row.name ?? "");
}

export function supplierNames(ids: Iterable<unknown>) {
  return namesBy(ids, (wanted) => getDb().select({ _id: suppliers._id, name: suppliers.name }).from(suppliers).where(inArray(suppliers._id, wanted)), (row) => row.name ?? "");
}

export async function customerNames(ids: Iterable<unknown>): Promise<Map<string, { name: string; phone: string }>> {
  const wanted = valid(ids);
  if (wanted.length === 0) return new Map();
  const rows = await getDb()
    .select({ _id: customers._id, name: customers.name, phone: customers.phone })
    .from(customers)
    .where(inArray(customers._id, wanted));
  return new Map(rows.map((row) => [String(row._id), { name: row.name ?? "", phone: row.phone ?? "" }]));
}
