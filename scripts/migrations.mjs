/**
 * The committed PostgreSQL migrations, and how a database stands against them.
 *
 * `pnpm db:migrate` (scripts/migrate.mjs) applies the folders under
 * lib/pg/migrations with Drizzle's own migrator, and nothing else: no schema
 * diff ever reaches a customer's database (docs/POSTGRESQL_MIGRATION.md §3.1).
 * Each folder is `<YYYYMMDDHHMMSS>_<name>/migration.sql` (+ snapshot.json),
 * written by `drizzle-kit generate` and read in full by a person before it
 * was committed. Once released, a folder is never edited; a fix is a new one.
 *
 * This file holds the parts that need no database: where the folder is,
 * reading it exactly as the migrator does, comparing it with the rows the
 * migrator writes, and reading DATABASE_URL. `tests/migrations-registry.test.ts`
 * pins them.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The committed migrations, one folder each. */
export const MIGRATIONS_FOLDER = path.join(ROOT, "lib", "pg", "migrations");

/**
 * Where the migrator records what it applied: Drizzle's defaults, named here
 * so `--list` reads the same table `migrate()` writes (and test:pg resets).
 */
export const MIGRATIONS_SCHEMA = "drizzle";
export const MIGRATIONS_TABLE = "__drizzle_migrations";

/** A folder name as drizzle-kit writes it: a UTC timestamp, then a snake_case name. */
export const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+$/;

/**
 * @typedef {{ name: string, hash: string, statements: number }} LocalMigration
 * @typedef {{ name: string | null, hash: string, appliedAt: Date | string | null }} AppliedRow
 */

/**
 * The committed migrations in the order the migrator applies them, each with
 * the sha256 of its SQL (the hash the migrator records) and its statement
 * count. Drizzle's own reader, so the two can never disagree.
 *
 * @param {string} [folder]
 * @returns {LocalMigration[]}
 */
export function localMigrations(folder = MIGRATIONS_FOLDER) {
  return readMigrationFiles({ migrationsFolder: folder }).map((migration) => ({
    name: migration.name,
    hash: migration.hash,
    statements: migration.sql.filter((statement) => statement.trim() !== "").length,
  }));
}

/**
 * Where a database stands against the committed migrations.
 *
 * - `applied`: committed and recorded as applied, in commit order.
 * - `pending`: committed and not yet applied; what `migrate()` runs, in order.
 * - `changed`: applied, but the committed SQL is no longer what was applied.
 *   The migrator never runs a migration twice, so that database lacks the
 *   edit: a released migration was changed, which §3.1 forbids.
 * - `unknown`: recorded in the database but not committed here: the database
 *   was migrated by a newer or a different build.
 *
 * The migrator matches by folder name; a row from an old journal without a
 * name is matched by its hash.
 *
 * @param {LocalMigration[]} local
 * @param {AppliedRow[]} rows
 */
export function compareMigrations(local, rows) {
  const byHash = new Map(local.map((migration) => [migration.hash, migration.name]));
  /** @type {Map<string, AppliedRow>} */
  const recorded = new Map();
  /** @type {string[]} */
  const unknown = [];
  for (const row of rows) {
    const name = row.name ?? byHash.get(row.hash) ?? null;
    if (name === null) unknown.push(`(unnamed, sha256 ${row.hash.slice(0, 12)}…)`);
    else recorded.set(name, row);
  }
  const committed = new Set(local.map((migration) => migration.name));
  for (const name of recorded.keys()) if (!committed.has(name)) unknown.push(name);

  const applied = [];
  const pending = [];
  const changed = [];
  for (const migration of local) {
    const row = recorded.get(migration.name);
    if (!row) {
      pending.push(migration);
      continue;
    }
    applied.push({ ...migration, appliedAt: row.appliedAt });
    if (row.hash !== migration.hash) changed.push(migration.name);
  }
  return { applied, pending, changed, unknown };
}

/**
 * The database `pnpm db:migrate` works on: DATABASE_URL, the one the app
 * reads. Throws a message for the operator when it is missing or is not a
 * postgresql:// URL.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function databaseUrl(env) {
  const url = env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Put it in .env (postgresql://user:password@host:5432/posify) or in the environment.");
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("DATABASE_URL is not a URL. It looks like postgresql://user:password@host:5432/posify.");
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`DATABASE_URL must be a postgresql:// URL, not ${parsed.protocol}//.`);
  }
  return url;
}

/**
 * The database for the operator to read: its name and host, never the
 * password.
 *
 * @param {string} url
 */
export function describeDatabase(url) {
  try {
    const parsed = new URL(url);
    const name = decodeURIComponent(parsed.pathname.replace(/^\//, "")) || "(default database)";
    return `${name} on ${parsed.host || "(default host)"}`;
  } catch {
    return "(unreadable DATABASE_URL)";
  }
}
