#!/usr/bin/env node
/**
 * Runs `tests/*.pg.test.ts` against the local PostgreSQL test database, and
 * nothing else.
 *
 *   pnpm test:pg                                 every pg test
 *   pnpm test:pg tests/pg-foundation.pg.test.ts  just these files
 *   pnpm test:pg --bail                          stop at the first failing file
 *
 * The database is named by POSIFY_PG_TEST_URL alone, never by DATABASE_URL
 * or `.env`: a suite writes and deletes rows, and before every file this
 * script empties the whole database. So it refuses a URL unless its host is
 * 127.0.0.1 and its database name ends in `_test` (posify_test on the
 * author's PC, docs/POSTGRESQL_IMPLEMENTATION.md §4).
 *
 * For each file, one at a time:
 *  1. drop the `public` and `drizzle` schemas and create `public` again;
 *  2. apply the committed migrations in lib/pg/migrations, with Drizzle's
 *     migrator, exactly as `pnpm db:migrate` will on a customer's server;
 *  3. run the file with PG_DB_TESTS=1 and DATABASE_URL set to the test URL.
 *     POSIFY_PG_URL is removed from its environment, so a suite cannot reach
 *     the dev database by mistake.
 *
 * The password is never printed.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "lib", "pg", "migrations");

/**
 * Returns `url` when it names a database whose name ends in `_test` on
 * 127.0.0.1; throws otherwise. Fails closed: `localhost` (a hosts file can
 * point it anywhere), a second host, a `host`/`hostaddr` parameter (which
 * would override the one in the URL) and a URL it cannot read are refused.
 */
export function assertLocalPgUrl(url) {
  const refuse = (why) => {
    throw new Error(`test:pg refuses to run: ${why}. Set POSIFY_PG_TEST_URL to postgresql://…@127.0.0.1:5432/posify_test.`);
  };
  if (typeof url !== "string" || url === "") refuse("POSIFY_PG_TEST_URL is not set");
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    refuse("POSIFY_PG_TEST_URL is not a URL");
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") refuse("POSIFY_PG_TEST_URL is not a postgresql:// URL");
  if (parsed.hostname !== "127.0.0.1") refuse(`the URL names "${parsed.hostname}", not 127.0.0.1`);
  for (const key of parsed.searchParams.keys()) {
    if (/^host(addr)?$/i.test(key)) refuse(`the URL sets "${key}", which overrides its host`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+_test$/.test(database)) refuse(`the database "${database}" does not end in _test`);
  return url;
}

/** `url` without its password, for logs. */
export function maskPgUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return "(unreadable URL)";
  }
}

function resolveFiles(args) {
  const all = readdirSync(path.join(ROOT, "tests"))
    .filter((name) => name.endsWith(".pg.test.ts"))
    .sort()
    .map((name) => `tests/${name}`);
  if (args.length === 0) return all;
  const files = args.map((arg) => arg.replace(/\\/g, "/"));
  for (const file of files) {
    if (!/\.pg\.test\.ts$/.test(file)) throw new Error(`test:pg runs pg tests only: ${file}`);
    if (!all.includes(file)) throw new Error(`test:pg: no such pg test: ${file}`);
  }
  return [...new Set(files)];
}

/** Empty the database and apply the committed migrations. */
export async function resetDatabase(url) {
  const { default: pg } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const pool = new pg.Pool({ connectionString: url, max: 1, application_name: "posify test:pg" });
  try {
    // The tables first, 50 at a time, each batch its own transaction: one `drop schema … cascade` over every table and
    // index takes a lock per object, more than PostgreSQL's default lock table holds ("out of shared memory").
    const { rows: tables } = await pool.query("select quote_ident(tablename) as name from pg_tables where schemaname = 'public'");
    for (let index = 0; index < tables.length; index += 50) {
      await pool.query(`drop table if exists ${tables.slice(index, index + 50).map((row) => `public.${row.name}`).join(", ")} cascade`);
    }
    await pool.query("drop schema if exists drizzle cascade; drop schema if exists public cascade; create schema public;");
    if (existsSync(MIGRATIONS) && readdirSync(MIGRATIONS).length > 0) {
      await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS });
    } else {
      console.warn("test:pg — lib/pg/migrations is empty: the database has no tables.");
    }
  } finally {
    await pool.end();
  }
}

function runVitest(file, env) {
  // Its bin: `exports` does not list it, `package.json` is listed.
  const vitest = path.join(path.dirname(createRequire(path.join(ROOT, "package.json")).resolve("vitest/package.json")), "vitest.mjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [vitest, "run", file], { cwd: ROOT, stdio: "inherit", env });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

async function main(argv) {
  const bail = argv.includes("--bail");
  const files = resolveFiles(argv.filter((arg) => arg !== "--bail"));
  const url = assertLocalPgUrl(process.env.POSIFY_PG_TEST_URL);
  console.log(`test:pg — ${maskPgUrl(url)}, ${files.length} file(s), one at a time.`);

  const results = [];
  for (const file of files) {
    console.log(`\n── ${file} ──`);
    await resetDatabase(url);
    const env = { ...process.env, CI: "1", PG_DB_TESTS: "1", DATABASE_URL: url };
    delete env.POSIFY_PG_URL;
    const code = await runVitest(file, env);
    results.push({ file, ok: code === 0 });
    if (code !== 0 && bail) break;
  }

  console.log("\ntest:pg — summary");
  for (const { file, ok } of results) console.log(`  ${ok ? "pass" : "FAIL"}  ${file}`);
  if (results.length < files.length) console.log(`  (${files.length - results.length} not run: --bail)`);
  const failed = results.filter((result) => !result.ok).length;
  return failed === 0 && results.length === files.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
