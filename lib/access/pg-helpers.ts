import { isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { ApiError } from "@/lib/api/errors";
import { sqlState } from "@/lib/pg/transaction";

/**
 * Small pieces the org and sign-in services share on PostgreSQL, where
 * MongoDB behaved a certain way by itself.
 */

/**
 * `column ORDER BY` byte by byte, as MongoDB compared strings: names sort the
 * same whatever collation the database was made with ("Zed" before "abe").
 */
export function byBytes(column: AnyColumn | SQL): SQL {
  return sql`${column} collate "C"`;
}

/**
 * The column holds `instant`, to the millisecond: a version read back into a
 * JavaScript `Date` (milliseconds) still matches a timestamp the database
 * wrote with microseconds (`now()`). Null matches null.
 */
export function sameInstant(column: AnyColumn, instant: Date | null | undefined): SQL {
  if (!instant) return isNull(column);
  return sql`date_trunc('milliseconds', ${column}) = ${instant}`;
}

/**
 * The 409 a duplicate key answered on MongoDB (lib/api/errors.ts read the
 * index's field from the error): "A record with this <field> already exists",
 * code DUPLICATE_KEY. Null for any other error.
 */
export function duplicateKeyError(error: unknown, field?: string): ApiError | null {
  if (sqlState(error) !== "23505") return null;
  return new ApiError(
    field ? `A record with this ${field} already exists` : "A record with these details already exists",
    409,
    "DUPLICATE_KEY",
  );
}

/** Whether the database refused a write for a unique key (optionally, that constraint). */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (sqlState(error) !== "23505") return false;
  if (!constraint) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    if ((current as { constraint?: unknown }).constraint === constraint) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** `text` with LIKE's wildcards taken literally. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => "\\" + char);
}

/**
 * The column holds `text` anywhere in it, ignoring case: what a MongoDB
 * `$regex` of the escaped search (`sanitizeSearchString`) with `$options: "i"`
 * matched. A null column matches nothing.
 */
export function containsText(column: AnyColumn | SQL, text: string): SQL {
  return sql`${column} ilike ${`%${escapeLike(text)}%`}`;
}
