import "server-only";

import { inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { isUniqueViolation } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import type { Executor, Tx } from "@/lib/pg/transaction";

/**
 * What the accounting, expense and banking services share on PostgreSQL,
 * where MongoDB and Mongoose did these things for them: the handle a query
 * runs on, ids as they are stored, the viewer's branches as a condition, the
 * "who did it" columns, and a unique key's refusal told apart.
 *
 * Inside a transaction every read runs one after the other: one client holds
 * the transaction and takes one query at a time (pg 9 refuses two). Outside
 * one, reads may run side by side on the pool.
 */

export type { Executor, Tx };

/** The caller's transaction when there is one, else the pool. */
export function executorOf(tx?: Tx | null): Executor {
  return tx ?? getDb();
}

/**
 * An id as it is stored: lower case. MongoDB read an ObjectId given in either
 * case as the same id; a `varchar` compares case and all.
 */
export function idOf(value: unknown): string {
  return String(value).toLowerCase();
}

/** An id, or null when it is none (empty, or not 24 hex characters). */
export function idOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  return isValidId(text) ? text.toLowerCase() : null;
}

/** The valid ids among `values`, lower case and once each. */
export function idsOf(values: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const id = idOrNull(value);
    if (id) out.add(id);
  }
  return [...out];
}

/**
 * The viewer's branches as a condition on `column` (Mongo's `locationId: {
 * $in: … }`): none for someone who sees every branch, nothing at all for
 * someone who sees none.
 */
export function inBranches(scope: LocationScope, column: AnyColumn | SQL): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  if (scope.locationIds.length === 0) return sql`false`;
  return inArray(column as AnyColumn, scope.locationIds.map(idOf));
}

/** `column IN (ids)`, false for none (Drizzle refuses an empty list). */
export function inIds(column: AnyColumn, ids: readonly string[]): SQL {
  return ids.length === 0 ? sql`false` : inArray(column, [...ids]);
}

/**
 * A "who did it" (`{ userId, name }`) as its two columns' values. A user id
 * that is no ObjectId ("system", a script) is left out, as `actorRef` left it
 * out of the Mongo document.
 */
export function actorValues(actor: { userId?: string | null; name?: string | null } | null | undefined): { userId: string | null; name: string | null } {
  const userId = actor?.userId && isValidId(String(actor.userId)) ? String(actor.userId).toLowerCase() : null;
  return { userId, name: actor?.name?.trim() || null };
}

/** The two columns back as the document's `{ userId, name }`, a missing part left out (a lean read's shape). */
export function actorRecord(userId: string | null | undefined, name: string | null | undefined): { userId?: string; name?: string } {
  return { ...(userId ? { userId } : {}), ...(name ? { name } : {}) };
}

/** A unique key refused the write: PostgreSQL's 23505 (the money documents share this test). */
export function isDuplicateKeyError(error: unknown): boolean {
  return isUniqueViolation(error);
}

/** `column` holds a business day ("YYYY-MM-DD") from `from` through `to`, each optional. */
export function dayBetween(column: AnyColumn | SQL, from?: string | null, to?: string | null): SQL | undefined {
  if (from && to) return sql`${column} between ${from} and ${to}`;
  if (from) return sql`${column} >= ${from}`;
  if (to) return sql`${column} <= ${to}`;
  return undefined;
}

/** `column` is within `[from, to]`, each optional (Mongo's `{ $gte, $lte }` on a Date). */
export function instantBetween(column: AnyColumn | SQL, from?: Date | null, to?: Date | null): SQL | undefined {
  if (from && to) return sql`${column} between ${from} and ${to}`;
  if (from) return sql`${column} >= ${from}`;
  if (to) return sql`${column} <= ${to}`;
  return undefined;
}

/** A NULL column is left out of a record (a lean read never had it), any other value kept. */
export function present<K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
