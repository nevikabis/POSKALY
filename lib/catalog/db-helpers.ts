import "server-only";

import { and, eq, ilike, like, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { ApiError, ValidationError } from "@/lib/api/errors";
import { db } from "@/lib/pg/client";
import { sqlState, type Executor, type Tx } from "@/lib/pg/transaction";

/**
 * What the catalogue's services (lib/catalog, lib/products, lib/tax and
 * lib/invoice-templates) share on PostgreSQL, where MongoDB and Mongoose
 * did these things for them: the handle a query runs on, a duplicate key or
 * a broken foreign key told apart by the rule it broke, the searches
 * `$regex` made, the edit-version pin, and the shape of a lean read.
 */

/** The caller's transaction when there is one, else the pool. */
export function executorFor(tx?: Tx | null): Executor {
  return tx ?? db;
}

/**
 * An id as it is stored: lower case. MongoDB read an ObjectId given in either
 * case as the same id; a `varchar` compares case and all.
 */
export function storedId(id: string): string {
  return id.toLowerCase();
}

// ---------------------------------------------------------------------------
// Errors by the rule they broke
// ---------------------------------------------------------------------------

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

/** The constraint or index a database error names, looked for through `cause` (Drizzle wraps the driver's error). */
function constraintOf(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const name = (current as { constraint?: unknown }).constraint;
    if (typeof name === "string" && name) return name;
    current = (current as { cause?: unknown }).cause;
  }
  return "";
}

/**
 * The unique index a write broke (MongoDB's duplicate key, `11000`), or null
 * when the error is something else. The services name their unique indexes
 * (lib/pg/schema/catalog.ts), so this tells which rule it was, as Mongo's
 * `keyPattern` did.
 */
export function uniqueViolation(error: unknown): string | null {
  return sqlState(error) === UNIQUE_VIOLATION ? constraintOf(error) : null;
}

/** The foreign key a write or a delete broke, or null when the error is something else. */
export function foreignKeyViolation(error: unknown): string | null {
  return sqlState(error) === FOREIGN_KEY_VIOLATION ? constraintOf(error) : null;
}

/**
 * The 409 the API layer gave a MongoDB duplicate key (lib/api/errors.ts),
 * for a unique rule a service did not answer for itself: two saves racing
 * for one slug, say.
 */
export function duplicateKeyError(field: string): ApiError {
  return new ApiError(`A record with this ${field} already exists`, 409, "DUPLICATE_KEY");
}

/**
 * What Mongoose's ValidationError was for a record a service built itself
 * (lib/products/product-validation.ts): the same 400, path → message, and an
 * import row lists its messages alone, as it did for Mongoose's.
 */
export class RecordValidationError extends ValidationError {}

/**
 * The 400 a Mongoose CastError got from the API layer (lib/api/errors.ts):
 * an id that is not one, read where nothing checked it first.
 */
export function castError(path: string): ValidationError {
  const error = new ValidationError({ [path]: [`Invalid value for ${path}`] });
  error.message = `Invalid value for ${path}`;
  return error;
}

// ---------------------------------------------------------------------------
// Searches
// ---------------------------------------------------------------------------

/** `text` taken literally inside a LIKE pattern: `%`, `_` and `\` escaped. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** `text` anywhere in the column, in any case: what `$regex: <escaped text>, $options: "i"` matched. */
export function containsText(column: AnyColumn | SQL, text: string): SQL {
  return ilike(column, `%${escapeLike(text)}%`);
}

/** The column starts with `text`, case and all: `$regex: "^<escaped text>"`. */
export function startsWithText(column: AnyColumn | SQL, text: string): SQL {
  return like(column, `${escapeLike(text)}%`);
}

// ---------------------------------------------------------------------------
// Versions and timestamps
// ---------------------------------------------------------------------------

/**
 * The same instant to the millisecond. A JavaScript Date holds milliseconds,
 * and so does every version a screen pins (lib/catalog/edit-version.ts); a
 * timestamptz holds microseconds, and one PostgreSQL wrote itself (`now()`)
 * has them. Reading one back drops them, so this compares what was read.
 */
export function sameMillisecond(column: AnyColumn, at: Date | number): SQL {
  return sql`date_trunc('milliseconds', ${column}) = ${new Date(at).toISOString()}::timestamptz`;
}

/**
 * The row by id, and when an edit pins a version, still at that version, so
 * a save that landed between the check and the write still answers 412
 * (lib/catalog/edit-version.ts).
 */
export function pinnedRow(idColumn: AnyColumn, updatedAtColumn: AnyColumn, id: string, expected: number | undefined): SQL {
  const byId = eq(idColumn, id);
  return expected === undefined ? byId : (and(byId, sameMillisecond(updatedAtColumn, expected)) ?? byId);
}

/**
 * The column left as it is: `updatedAt: unchanged(table.updatedAt)` in a
 * write that is not an edit (a product count, a stock cache), as Mongoose's
 * `timestamps: false` did, so an edit form's pin survives it.
 */
export function unchanged(column: AnyColumn): SQL {
  return sql`${column}`;
}

// ---------------------------------------------------------------------------
// Rows as a lean read gave documents
// ---------------------------------------------------------------------------

/** `T` with each nullable field optional instead: what `withoutNulls` returns. */
export type NullsOmitted<T> = {
  [K in keyof T as null extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as null extends T[K] ? K : never]?: Exclude<T[K], null>;
};

/**
 * The row as MongoDB's lean read gave the document: a field that was never
 * set (NULL here) left out rather than null, so what a screen gets back, and
 * what an audit row compares, reads as before. For tables whose nullable
 * columns are all fields of that kind.
 */
export function withoutNulls<T extends Record<string, unknown>>(row: T): NullsOmitted<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) if (value !== null) out[key] = value;
  return out as NullsOmitted<T>;
}
