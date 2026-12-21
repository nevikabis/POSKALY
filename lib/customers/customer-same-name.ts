import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { ConflictError } from "@/lib/api/errors";
import {
  SAME_NAME_CONFLICT,
  SAME_NAME_LIMIT,
  pickSameNameMatches,
  sameNameKey,
  type SameNameMatch,
} from "@/lib/customers/customer-duplicates";
import { getDb } from "@/lib/pg/client";
import { customers, customerSearchKeys } from "@/lib/pg/schema";

/**
 * Customers already named like a new one (gap A): the back office's add is
 * held while there are any, and the import's preview flags its rows.
 *
 * Found by one equality on the name search keys (the folded whole name is
 * always one of a customer's keys), then the whole name compared, since a
 * later word's key ("hasan mahmud" of "Abdul Hasan Mahmud") is a key too.
 */

/** Enough candidates to fill the list after the whole-name check drops the partial ones. */
const CANDIDATES = 50;

/** The customers whose name keys hold one of `keys`. */
function withNameKey(keys: readonly string[]) {
  return sql`${customers._id} in (select ${customerSearchKeys.customerId} from ${customerSearchKeys}
    where ${and(eq(customerSearchKeys.kind, "name"), inArray(customerSearchKeys.key, [...keys]))})`;
}

export async function findSameNameCustomers(name: string, limit = SAME_NAME_LIMIT): Promise<SameNameMatch[]> {
  const key = sameNameKey(name);
  if (!key) return [];
  const rows = await getDb()
    .select({
      _id: customers._id,
      name: customers.name,
      phone: customers.phone,
      email: customers.email,
      company: customers.company,
      isActive: customers.isActive,
    })
    .from(customers)
    .where(withNameKey([key]))
    .orderBy(desc(customers.isActive), desc(customers.createdAt))
    .limit(CANDIDATES);
  return pickSameNameMatches(name, rows, limit).map((row) => ({
    id: row._id,
    name: row.name,
    phone: row.phone ?? "",
    email: row.email ?? "",
    company: row.company ?? "",
    isActive: row.isActive !== false,
  }));
}

/** Folded names (`sameNameKey`) that some customer already has, out of `names`. */
export async function existingSameNameKeys(names: readonly string[]): Promise<Set<string>> {
  const keys = [...new Set(names.map(sameNameKey).filter(Boolean))];
  if (keys.length === 0) return new Set();
  const rows = await getDb().select({ name: customers.name }).from(customers).where(withNameKey(keys));
  const wanted = new Set(keys);
  return new Set(rows.map((row) => sameNameKey(row.name)).filter((key) => wanted.has(key)));
}

/** The hold: 409 with `details.code: "same_name"` and who they are, so the form can offer to open one or add anyway. */
export function sameNameConflict(matches: SameNameMatch[]): ConflictError {
  return new ConflictError(
    matches.length === 1
      ? `A customer named ${matches[0]!.name} already exists`
      : `${matches.length} customers with this name already exist`,
    { code: SAME_NAME_CONFLICT, matches },
  );
}
