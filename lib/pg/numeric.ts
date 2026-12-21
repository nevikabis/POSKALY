/**
 * PostgreSQL `numeric` values as JavaScript numbers.
 *
 * The `pg` driver hands `numeric` (and `bigint`, and every `sum()`, `avg()`
 * and `count()`) back as a string, so that no digit is lost on the way. Left
 * as strings they turn arithmetic into text: `"10" + "5"` is `"105"`, and a
 * comparison of `"9" > "10"` is true (docs/POSTGRESQL_MIGRATION.md §11).
 *
 * The money, quantity and rate columns (lib/pg/columns.ts) already arrive as
 * numbers. What does not is a value Drizzle cannot type: an aggregate, a
 * `sql` expression, a row from `db.execute`. Turn those into numbers here,
 * for example `sql<number>\`sum(${saleLines.total})\`.mapWith(parseNumeric)`.
 *
 * Both helpers refuse what is not a plain decimal (`NaN`, `Infinity`, an empty
 * string, a word) rather than let a `NaN` travel into a total.
 */

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A numeric value as a number; throws when it is not one. */
export function parseNumeric(value: string | number | bigint): number {
  const parsed = toNumber(value);
  if (parsed === null) {
    throw new TypeError(`Not a numeric value: ${JSON.stringify(String(value))}`);
  }
  return parsed;
}

/**
 * Like {@link parseNumeric}, but SQL `NULL` (an aggregate over no rows, a
 * left join that found nothing) stays `null` instead of failing.
 */
export function parseNumericOrNull(value: string | number | bigint | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return parseNumeric(value);
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "string" || !DECIMAL.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
