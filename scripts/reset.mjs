import { env, exit } from "node:process";

/**
 * Database Reset Script
 *
 * Empties THIS APP's tables, so `pnpm db:reset && pnpm db:seed` rebuilds a
 * business from nothing but the seed — and leaves anything else in the
 * database alone.
 *
 * Which tables those are is derived from the app's own schema (every table
 * lib/pg/schema defines, sign-ins and sessions included), never from a list
 * written here: a list drifts the moment a session adds a table without
 * coming back to it, and a "fresh" database then keeps rows that belong to
 * records the reset just deleted.
 *
 * Deriving it from the schema avoids the opposite risk too: a PostgreSQL
 * server usually hosts more than one database and a URL can be pointed at the
 * wrong one, so "empty every table I can see" is not a safe reading of
 * "reset". A table this app does not define is reported and left untouched.
 *
 * Rows are DELETED (one TRUNCATE of every table at once), tables are not
 * dropped: the tables, their indexes and triggers, and the record of which
 * migrations ran (`drizzle.__drizzle_migrations`) are what `pnpm db:migrate`
 * built, and a reseeded store has to keep them. The counters start again.
 * A table of another app that points at one of these refuses the TRUNCATE,
 * and then nothing is emptied.
 */

async function resetDatabase() {
  if (!env.DATABASE_URL) {
    console.error("❌ Missing DATABASE_URL in environment.");
    exit(1);
  }

  const [{ getDb, closeDb }, { appTableNames, tablesInDatabase }, { sql }] = await Promise.all([
    import("@/lib/pg/client"),
    import("@/lib/install/app-tables"),
    import("drizzle-orm"),
  ]);

  try {
    const db = getDb();
    await db.execute(sql`select 1`);
    console.log("✓ Connected to PostgreSQL");
    console.log("\n🗑️  Starting database reset...\n");

    const owned = new Set(appTableNames());
    const present = await tablesInDatabase(db);
    const tables = present.filter((name) => owned.has(name));
    const foreign = present.filter((name) => !owned.has(name));

    let totalDropped = 0;
    const counts = [];
    for (const name of tables) {
      const result = await db.execute(sql`select count(*)::bigint as n from ${sql.identifier(name)}`);
      counts.push([name, Number(result.rows[0]?.n ?? 0)]);
    }

    if (tables.length > 0) {
      await db.execute(sql`truncate table ${sql.join(tables.map((name) => sql.identifier(name)), sql`, `)} restart identity`);
    }
    for (const [name, rows] of counts) {
      if (rows > 0) {
        console.log(`   ✓ Cleared ${name} (${rows} rows)`);
        totalDropped += rows;
      }
    }

    if (tables.length === 0) {
      console.log("   This database has no posify tables: run `pnpm db:migrate` first.");
    }

    if (foreign.length > 0) {
      // Loud on purpose: a table this app does not define means either a
      // shared database, or a table that was dropped from the schema and left its data behind.
      console.log(
        `\n⚠️  Left untouched — not this app's tables (${foreign.length}):`,
      );
      console.log(`   ${foreign.join(", ")}`);
    }

    console.log("\n✅ Database reset completed successfully!\n");
    console.log(`Total rows deleted: ${totalDropped}\n`);
  } catch (error) {
    console.error("\n❌ Database reset failed:", error);
    throw error;
  } finally {
    await closeDb();
    console.log("✓ Disconnected from PostgreSQL");
  }
}

resetDatabase()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
