import "server-only";

import { and, eq, ilike, inArray, type AnyColumn, type SQL } from "drizzle-orm";
import { escapeLike } from "@/lib/catalog/db-helpers";
import { partySearchCondition } from "@/lib/parties/party-store";
import { phoneSearchKeys } from "@/lib/parties/search-keys";
import { db } from "@/lib/pg/client";
import { customerSearchKeys, customers } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * What the sales, drawer and receivables lists share on PostgreSQL where the
 * MongoDB filters used `$regex` and the customers' search keys.
 */

/** The column starts with `text`, in any case: `$regex: "^<escaped text>", $options: "i"`. */
export function startsWithIgnoringCase(column: AnyColumn | SQL, text: string): SQL {
  return ilike(column, `${escapeLike(text)}%`);
}

/** `text` anywhere in the column, in any case: `$regex: "<escaped text>", $options: "i"`. */
export function containsIgnoringCase(column: AnyColumn | SQL, text: string): SQL {
  return ilike(column, `%${escapeLike(text)}%`);
}

/** How many customers a list's search reads at most before it filters by them (the Mongo `.limit(50)`). */
const CUSTOMER_MATCHES = 50;

/** Customers whose phone has one of these digits' keys (Mongo `phoneKeys: { $in }`), up to 50. */
export async function customerIdsByPhoneDigits(digits: string, executor: Executor = db): Promise<string[]> {
  const keys = phoneSearchKeys(digits);
  if (keys.length === 0) return [];
  const rows = await executor
    .selectDistinct({ id: customerSearchKeys.customerId })
    .from(customerSearchKeys)
    .where(and(eq(customerSearchKeys.kind, "phone"), inArray(customerSearchKeys.key, keys)))
    .limit(CUSTOMER_MATCHES);
  return rows.map((row) => row.id);
}

/** Customers a typed term finds by name, phone or email (`partySearchFilter`), up to 50. */
export async function customerIdsBySearch(term: string, executor: Executor = db): Promise<string[]> {
  const condition = partySearchCondition("customer", term);
  if (!condition) return [];
  const rows = await executor.select({ id: customers._id }).from(customers).where(condition).limit(CUSTOMER_MATCHES);
  return rows.map((row) => row.id);
}
