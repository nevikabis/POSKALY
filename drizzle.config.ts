import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit, for the PostgreSQL schema (docs/POSTGRESQL_MIGRATION.md §3.1).
 *
 * - `drizzle-kit generate` writes a new migration folder under
 *   lib/pg/migrations from the difference between lib/pg/schema and the last
 *   migration. A person reads every generated `migration.sql` in full before
 *   it is committed; once committed and released it is never edited, only
 *   followed by a new migration.
 * - `drizzle-kit push` (schema straight into a database, no file) runs only
 *   against a local throwaway database: posify_dev or posify_test. A
 *   customer's database gets the committed SQL and nothing else.
 *
 * Only push needs a connection; it uses `DATABASE_URL`, like the app.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/pg/schema/index.ts",
  out: "./lib/pg/migrations",
  ...(process.env.DATABASE_URL ? { dbCredentials: { url: process.env.DATABASE_URL } } : {}),
});
