import { numeric, snakeCase, timestamp, varchar } from "drizzle-orm/pg-core";
import { newId } from "../ids";

/**
 * The column shapes every posify table is built from, so the same kind of
 * value has the same SQL type everywhere (docs/POSTGRESQL_MIGRATION.md §4.2,
 * decisions D9–D11).
 *
 * Tables are declared with {@link table}, never with Drizzle's plain
 * `pgTable`: it names each column after its property in snake_case
 * (`customerId` → `customer_id`, `createdAt` → `created_at`), so a schema file
 * lists properties only. A column given an explicit name keeps it; `idPk()`
 * does that to put the `_id` property on the column `id`.
 *
 * Schema files import from here by relative path (`../columns`), not `@/…`,
 * so drizzle-kit can load them without the app's path aliases.
 */

/** `pgTable` with snake_case column names. Use it for every table. */
export const table = snakeCase.table;

/** Length of a record id: 24 hex characters (D9, lib/ids.ts). */
export const ID_LENGTH = 24;

/**
 * The primary key: `_id: idPk()`.
 *
 * The property stays `_id`, as in the MongoDB documents, so the pages and
 * components that read `row._id` need no change (D10); the column is `id`.
 * A row inserted without one gets {@link newId}.
 */
export function idPk() {
  return varchar("id", { length: ID_LENGTH }).primaryKey().$defaultFn(newId);
}

/** A reference to another record's id: `customerId: idRef()`. Add `.notNull()` and `.references()` as needed. */
export function idRef() {
  return varchar({ length: ID_LENGTH });
}

/**
 * An amount of money: `numeric(19,4)` (D11).
 *
 * Read and written as a JavaScript number, as the MongoDB code has always
 * used, but stored exactly: no float rounding builds up in a balance. Four
 * decimals cover every currency's minor unit with room for unit prices.
 */
export function money() {
  return numeric({ precision: 19, scale: 4, mode: "number" });
}

/** A quantity: `numeric(20,6)`, six decimals because `MAX_UNIT_DECIMALS` is 6 (D11). */
export function qty() {
  return numeric({ precision: 20, scale: 6, mode: "number" });
}

/**
 * An amount of money per unit: a unit cost, a stock value worked from one, a
 * net unit price. `numeric(21,6)`, because those keep six decimals: costs are
 * rounded to `COST_PLACES` (lib/inventory/stock-math.ts) so a long run of
 * receipts does not drift, and an inclusive sale's net unit price to six
 * places (lib/tax/sale-totals.ts). `money()`'s four would cut them. The
 * integer part is as wide as `money()`'s, so any amount fits.
 */
export function cost() {
  return numeric({ precision: 21, scale: 6, mode: "number" });
}

/** A tax or discount rate in percent: `numeric(9,4)`, because `TAX_RATE_DECIMALS` is 4 (D11). */
export function rate() {
  return numeric({ precision: 9, scale: 4, mode: "number" });
}

/** A point in time: `timestamptz`, read as a `Date`. */
export function at() {
  return timestamp({ withTimezone: true, mode: "date" });
}

/**
 * `createdAt` and `updatedAt`, what mongoose's `timestamps: true` gave: spread
 * into a table (`...timestamps()`). Both are set on insert; Drizzle moves
 * `updatedAt` on every update it runs. An update written as raw SQL has to
 * set `updated_at` itself.
 */
export function timestamps() {
  return {
    createdAt: at().notNull().defaultNow(),
    updatedAt: at()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  };
}
