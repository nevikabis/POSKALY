/**
 * `pnpm db:migrate` — brings a database up to this release's schema.
 *
 *   pnpm db:migrate              apply every pending migration, in one transaction
 *   pnpm db:migrate --dry-run    show what would be applied; write nothing
 *   pnpm db:migrate --list       every migration, applied or pending; write nothing
 *
 * It applies the committed, reviewed SQL under lib/pg/migrations with
 * Drizzle's migrator, and nothing else: no schema diff, no `drizzle-kit push`
 * (docs/POSTGRESQL_MIGRATION.md §3.1). A new install runs it once before the
 * first start; an upgrade runs it after the new code is in place. The app
 * never changes the schema itself. Running it again applies nothing.
 *
 * The database is DATABASE_URL, the one the app reads: from the environment,
 * else from `.env` beside package.json (the environment wins, and no `.env`
 * is needed when the variable is set, as in the Docker image). The password
 * is never printed.
 *
 * Every pending migration runs inside ONE transaction: a failure rolls all of
 * them back and leaves the database as it was. Two runs at once on the same
 * database take turns (an advisory lock), so the second finds nothing to do.
 * It refuses a database that has a migration this code does not know: that
 * database was migrated by a newer or a different build.
 */

import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MIGRATIONS_FOLDER,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  compareMigrations,
  databaseUrl,
  describeDatabase,
  localMigrations,
} from "./migrations.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** pg_advisory_lock key: one `db:migrate` per database at a time. */
const MIGRATE_LOCK = 7_366_210_024;

const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

function parseArgs(argv) {
  const options = { dryRun: false, list: false, help: false };
  for (const arg of argv) {
    if (arg === "--dry-run" || arg === "--dry") options.dryRun = true;
    else if (arg === "--list" || arg === "-l") options.list = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else return { ...options, unknown: arg };
  }
  return { ...options, unknown: null };
}

function printHelp() {
  console.log(`
${BOLD}pnpm db:migrate${RESET} — bring the database up to this release's schema.

  ${BOLD}pnpm db:migrate${RESET}              apply every pending migration, in one transaction
  ${BOLD}pnpm db:migrate --dry-run${RESET}    show what would be applied; write nothing
  ${BOLD}pnpm db:migrate --list${RESET}       every migration, applied or pending; write nothing

${DIM}The database is DATABASE_URL (the environment, else .env). Take a backup
before applying migrations to a database with real data in it.${RESET}
`);
}

function formatDate(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

/** The journal's rows, or none when the migrator has never run here. Writes nothing. */
async function appliedRows(client) {
  const qualified = `${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`;
  const { rows: found } = await client.query("select to_regclass($1) is not null as present", [qualified]);
  if (!found[0].present) return [];
  const { rows } = await client.query(`select * from "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" order by id`);
  return rows.map((row) => ({ name: row.name ?? null, hash: row.hash, appliedAt: row.applied_at ?? null }));
}

function printState(state, { all }) {
  const total = state.applied.length + state.pending.length;
  if (all) {
    console.log(`\n${BOLD}Migrations${RESET} ${DIM}(${total} committed)${RESET}`);
    const width = Math.max(...[...state.applied, ...state.pending].map((m) => m.name.length));
    for (const migration of state.applied) {
      console.log(`  applied  ${migration.name.padEnd(width)}  ${DIM}${formatDate(migration.appliedAt)}${RESET}`);
    }
    for (const migration of state.pending) {
      console.log(`  pending  ${migration.name.padEnd(width)}  ${DIM}${migration.statements} statement(s)${RESET}`);
    }
  } else if (state.pending.length > 0) {
    console.log(`\n${BOLD}Pending${RESET}`);
    const width = Math.max(...state.pending.map((m) => m.name.length));
    for (const migration of state.pending) {
      console.log(`  ${migration.name.padEnd(width)}  ${DIM}${migration.statements} statement(s)${RESET}`);
    }
  }
  console.log(`\n${state.applied.length} applied, ${state.pending.length} pending.`);
  for (const name of state.changed) {
    console.warn(
      `\n⚠ ${name} was changed after this database applied it. The migrator never runs a migration twice, ` +
        "so this database does not have the change. A released migration is never edited; the fix belongs in a new one.",
    );
  }
}

function refuseUnknown(unknown) {
  console.error(
    `\n❌ This database has ${unknown.length} migration(s) this code does not have:\n` +
      unknown.map((name) => `     ${name}\n`).join("") +
      "   It was migrated by a newer or a different build of posify. Run that build against it, or restore a backup " +
      "taken before it. Nothing was applied.",
  );
}

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }
  if (options.unknown) {
    console.error(`❌ Unknown argument: ${options.unknown}`);
    printHelp();
    return 1;
  }

  const envFile = path.join(ROOT, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const url = databaseUrl(process.env);
  const local = localMigrations(MIGRATIONS_FOLDER);
  if (local.length === 0) throw new Error(`No migrations under ${path.relative(ROOT, MIGRATIONS_FOLDER)}: this copy of posify is incomplete.`);

  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000, application_name: "posify db:migrate" });
  const client = await pool.connect();
  let locked = false;
  try {
    console.log(`db:migrate — ${describeDatabase(url)}`);
    const readOnly = options.dryRun || options.list;
    if (!readOnly) {
      // The state is read after the lock: a run that waited sees what the first one applied.
      const { rows } = await client.query("select pg_try_advisory_lock($1) as got", [MIGRATE_LOCK]);
      if (!rows[0].got) {
        console.log("Another pnpm db:migrate is running on this database; waiting for it to finish …");
        await client.query("select pg_advisory_lock($1)", [MIGRATE_LOCK]);
      }
      locked = true;
    }

    const state = compareMigrations(local, await appliedRows(client));
    printState(state, { all: options.list });
    if (state.unknown.length > 0) {
      refuseUnknown(state.unknown);
      return 1;
    }
    if (readOnly) {
      if (options.dryRun && state.pending.length > 0) {
        console.log(`${DIM}Dry run: nothing was written. \`pnpm db:migrate\` applies the ${state.pending.length} pending migration(s) in one transaction.${RESET}`);
      }
      return 0;
    }
    if (state.pending.length === 0) {
      console.log("The database is up to date. Nothing to apply.");
      return 0;
    }

    const [{ drizzle }, { migrate }] = await Promise.all([
      import("drizzle-orm/node-postgres"),
      import("drizzle-orm/node-postgres/migrator"),
    ]);
    console.log(`\nApplying ${state.pending.length} migration(s) in one transaction …`);
    try {
      await migrate(drizzle({ client }), {
        migrationsFolder: MIGRATIONS_FOLDER,
        migrationsSchema: MIGRATIONS_SCHEMA,
        migrationsTable: MIGRATIONS_TABLE,
      });
    } catch (error) {
      const cause = error?.cause ?? error;
      console.error(
        `\n❌ A migration failed, so the transaction was rolled back: nothing was applied.\n   ${cause?.message ?? cause}` +
          (cause?.detail ? `\n   ${cause.detail}` : ""),
      );
      return 1;
    }
    const after = compareMigrations(local, await appliedRows(client));
    for (const migration of state.pending) console.log(`  applied  ${migration.name}`);
    console.log(`\nDone: ${state.pending.length} applied; ${after.applied.length} of ${local.length} in place.`);
    return after.pending.length === 0 ? 0 : 1;
  } finally {
    if (locked) await client.query("select pg_advisory_unlock($1)", [MIGRATE_LOCK]).catch(() => undefined);
    client.release();
    await pool.end();
  }
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`\n❌ db:migrate failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
