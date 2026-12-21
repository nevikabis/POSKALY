/**
 * pnpm dev:sync-roles [--apply] [--only gift_cards.] [--only …]
 *
 * Development only. The preset roles (Administrator, Manager, Cashier, …) are
 * written once, when a database is installed, and never again
 * (lib/access/system-roles.ts), so a database made before a permission was
 * added to a preset never gets it: only the Owner, who holds every key, can
 * use the new screens. This gives each stored preset role the keys its
 * preset now grants and it lacks.
 *
 * Without --apply it only reports. It adds, never removes, and it also gives
 * back a key an owner took off a preset on purpose: read the report first.
 * `--only <prefix>` limits it to keys starting with the prefix (repeatable).
 *
 * Not for an installed business: once a release ships, a new preset key
 * reaches those through a migration (`pnpm db:migrate`).
 *
 * Needs .env (DATABASE_URL): run through pnpm, which loads it.
 */

import { argv, env, exit } from "node:process";

const args = argv.slice(2);
const apply = args.includes("--apply");
const only = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--only") {
    const prefix = args[i + 1]?.trim();
    if (!prefix || prefix.startsWith("--")) {
      console.error("Usage: pnpm dev:sync-roles [--apply] [--only <key prefix>]");
      exit(1);
    }
    only.push(prefix);
    i += 1;
  } else if (args[i] !== "--apply") {
    console.error(`Unknown argument: ${args[i]}\nUsage: pnpm dev:sync-roles [--apply] [--only <key prefix>]`);
    exit(1);
  }
}

if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL: run through pnpm dev:sync-roles, which loads .env.");
  exit(1);
}

/** Which server and database, never the credentials. */
function target(uri) {
  try {
    const url = new URL(uri);
    return `${url.hostname}${url.pathname && url.pathname !== "/" ? ` / ${decodeURIComponent(url.pathname.slice(1))}` : ""}`;
  } catch {
    return "(unreadable DATABASE_URL)";
  }
}

const [{ closeDb, getDb }, { assertAppTables }, { syncSystemRolePermissions }] = await Promise.all([
  import("@/lib/pg/client"),
  import("@/lib/install/app-tables"),
  import("@/lib/access/system-roles"),
]);

try {
  console.log(`Database: ${target(env.DATABASE_URL)}`);
  await assertAppTables(getDb());
  if (only.length > 0) console.log(`Only keys starting with: ${only.join(", ")}`);
  const rows = await syncSystemRolePermissions({ apply, only });
  if (rows.length === 0) {
    console.log("Every preset role already holds what its preset grants. Nothing to do.");
  } else {
    for (const row of rows) {
      console.log(`\n${row.name} (${row.slug}) ${apply ? "was given" : "lacks"} ${row.missing.length}:`);
      for (const key of row.missing) console.log(`  + ${key}`);
    }
    console.log(apply ? "\nDone. People on these roles get the keys at their next request." : "\nNothing written. Run again with --apply to give these keys.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  exit(1);
} finally {
  await closeDb();
}
