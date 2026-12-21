import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import type { Executor } from "@/lib/pg/transaction";
import * as schema from "@/lib/pg/schema";

/**
 * posify's own tables, as its schema (lib/pg/schema) defines them, and
 * whether the database in hand has them: what the scripts (`pnpm db:reset`,
 * `pnpm db:seed`, `pnpm create-admin`) ask before they touch anything.
 *
 * Derived from the schema, never a list written here: a list drifts the
 * moment a table is added, and a "fresh" database then keeps rows that belong
 * to records the reset just deleted. A table the schema does not define is
 * not posify's, whatever its name. The tables themselves come only from
 * `pnpm db:migrate`; nothing here creates one (docs/POSTGRESQL_MIGRATION.md §3.1).
 */

/** Every table posify's schema defines, by SQL name, sorted. */
export function appTableNames(): string[] {
  const names = new Set<string>();
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) names.add(getTableName(value));
  }
  return [...names].sort();
}

/** The ordinary tables in the connection's current schema (`public`), by name, sorted. */
export async function tablesInDatabase(executor: Executor): Promise<string[]> {
  const result = await executor.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE' order by table_name`,
  );
  return result.rows.map((row) => row.name);
}

/** posify's tables the database lacks: all of them before `pnpm db:migrate` ran. */
export async function missingAppTables(executor: Executor): Promise<string[]> {
  const present = new Set(await tablesInDatabase(executor));
  return appTableNames().filter((name) => !present.has(name));
}

/** The words a script stops with when the tables are not there. */
export function missingTablesMessage(missing: readonly string[]): string {
  const total = appTableNames().length;
  return missing.length === total
    ? "This database has no posify tables yet: run `pnpm db:migrate` first, then try again."
    : `This database lacks ${missing.length} of posify's tables (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}): ` +
        "run `pnpm db:migrate` to bring it up to date, then try again.";
}

/** Throws {@link missingTablesMessage} unless every posify table is there. */
export async function assertAppTables(executor: Executor): Promise<void> {
  const missing = await missingAppTables(executor);
  if (missing.length > 0) throw new Error(missingTablesMessage(missing));
}
