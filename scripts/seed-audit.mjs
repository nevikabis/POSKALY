/**
 * pnpm db:seed:audit — check a demo database against the demo's contract.
 *
 * What `pnpm db:seed --template=demo` runs at its end, on its own: the demo
 * data's rules, every demo record in place, no credential beyond the three
 * demo logins, and (unless --no-history) the books and the stock — the trial
 * balance is zero, every document posted what the rules say, the control
 * accounts equal their records, stock levels equal their movements, and every
 * flow the demo promises happened. Reads only; writes nothing.
 *
 *   pnpm db:seed:audit [--no-history] [--no-coverage] [--json]
 *
 * Exit 0 when every check passes, 1 otherwise.
 */
import { argv, env, exit } from "node:process";

const history = !argv.includes("--no-history");
const coverage = !argv.includes("--no-coverage");
const json = argv.includes("--json");
if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL: run through pnpm db:seed:audit, which loads .env.");
  exit(1);
}

const [{ getDb, closeDb }, { assertAppTables }, { demoShop }, { auditDemoBusiness }] = await Promise.all([
  import("@/lib/pg/client"),
  import("@/lib/install/app-tables"),
  import("@/lib/install/demo/demo-shop"),
  import("@/lib/install/demo/demo-books-audit"),
]);

try {
  await assertAppTables(getDb());
  const report = await auditDemoBusiness(demoShop(), { history, coverage });
  if (json) console.log(JSON.stringify(report, null, 2));
  else for (const check of report.checks) console.log(`${check.ok ? "✓" : "✗"} ${check.name}${check.detail ? ` — ${check.detail}` : ""}`);
  process.exitCode = report.ok ? 0 : 1;
} catch (error) {
  console.error(`✗ Audit failed to run: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await closeDb().catch(() => undefined);
}
