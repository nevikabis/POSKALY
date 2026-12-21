/**
 * pnpm accounting:reconcile — replay the documents through the posting rules.
 *
 * Posts whatever a live post missed (a recovery row, a crash between a
 * commit and its posting, journals from before an event was wired), and
 * nothing twice: every journal's key comes from its document. Read-only with
 * --dry-run. See lib/accounting/reconcile.ts.
 *
 *   pnpm accounting:reconcile [--dry-run] [--kind=sale,goods_receipt] [--from=2026-10-01] [--to=2026-10-31]
 *   pnpm accounting:reconcile --rebuild --kind=<one kind>   rebuild one kind's journals: reverse and re-post
 *                                                           those that differ, reverse those its documents
 *                                                           no longer post (G3), post the missing
 *   pnpm accounting:reconcile --json                        the report as JSON
 *
 * Then (G2) the customers' due and the suppliers' payable caches are compared
 * with their documents and rebuilt where they drifted (a dry run only lists them),
 * and so are the loyalty points, the lifetime points and each customer's
 * purchase figures per branch (CRM P9, P10).
 *
 * A rebuild never deletes: what it "drops" it reverses, dated with the
 * journal it reverses (a closed month moves it into the open one), so the
 * books keep both the mistake and the correction. Run it twice and the
 * second run changes nothing.
 *
 * Exit code: 0 the books follow the documents, 1 a failure, 2 something is
 * missing or a balance cache drifted (dry run), or a journal differs from the
 * rules or is no longer wanted (any run but a rebuild, which fixes them),
 * 3 stopped on the budget.
 */

import { argv, env, exit } from "node:process";

const args = argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

if (flag("help") || flag("h")) {
  console.log(`pnpm accounting:reconcile [--dry-run] [--kind=<a,b>] [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--rebuild --kind=<x>] [--budget=<seconds>] [--json]`);
  exit(0);
}
const known = new Set(["dry-run", "rebuild", "json", "kind", "from", "to", "budget"]);
for (const arg of args) {
  const name = arg.replace(/^--/, "").split("=")[0];
  if (!arg.startsWith("--") || !known.has(name)) {
    console.error(`Unknown argument: ${arg}`);
    exit(1);
  }
}
if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL: run through pnpm accounting:reconcile, which loads .env.");
  exit(1);
}

/** A day as typed; the reconcile reads it in the business timezone. */
const day = (text) => {
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    console.error(`Not a day: ${text} (YYYY-MM-DD)`);
    exit(1);
  }
  return text;
};

/** A customer's figures at a branch (CRM P10), or "none" for no row / nothing in the documents. */
const figures = (entry) =>
  entry ? `${entry.salesCount} sales, ${entry.salesTotal} spent, ${entry.returnsTotal} returned, last ${entry.lastSaleAt ? new Date(entry.lastSaleAt).toISOString() : "never"}` : "none";

const [{ getDb, closeDb }, { assertAppTables }, { reconcileAccounting }, { reconcileBalanceCaches }] = await Promise.all([
  import("@/lib/pg/client"),
  import("@/lib/install/app-tables"),
  import("@/lib/accounting/reconcile"),
  import("@/lib/accounting/balance-caches"),
]);

const json = flag("json");
let code = 0;
try {
  await assertAppTables(getDb());
  const report = await reconcileAccounting({
    dryRun: flag("dry-run"),
    rebuild: flag("rebuild"),
    kinds: value("kind")?.split(",").map((kind) => kind.trim()).filter(Boolean),
    fromDay: day(value("from")),
    toDay: day(value("to")),
    budgetMs: value("budget") ? Number(value("budget")) * 1000 : undefined,
    onProgress: json ? undefined : (kind, scanned) => console.log(`  ${kind}: ${scanned} scanned`),
  });
  const caches = await reconcileBalanceCaches({ dryRun: flag("dry-run") });
  if (json) {
    console.log(JSON.stringify({ ...report, caches }, null, 2));
  } else {
    if (report.recoveries) {
      console.log(`Recovery rows: ${report.recoveries.tried} tried, ${report.recoveries.recovered} posted, ${report.recoveries.failed.length} still failing`);
      for (const failure of report.recoveries.failed) console.log(`  ✗ ${failure.key}: ${failure.error}`);
    }
    for (const [kind, kindReport] of Object.entries(report.kinds)) {
      console.log(
        `${kind}: ${kindReport.scanned} documents, ${kindReport.missing} journals missing, ${kindReport.posted} posted, ` +
          `${kindReport.mismatched.length} different, ${kindReport.unwanted.length} no longer wanted` +
          `${report.rebuild ? `, ${kindReport.rebuilt} rebuilt, ${kindReport.dropped} reversed` : ""}, ${kindReport.failed.length} failed`,
      );
      for (const entry of kindReport.missingKeys.slice(0, 20)) console.log(`  + ${entry.key}`);
      for (const entry of kindReport.mismatched.slice(0, 20)) console.log(`  ≠ ${entry.key} (${entry.journal})`);
      for (const entry of kindReport.unwanted.slice(0, 20)) console.log(`  − ${entry.key} (${entry.journal})`);
      for (const failure of kindReport.failed.slice(0, 20)) console.log(`  ✗ ${failure.sourceId}: ${failure.error}`);
    }
    for (const [party, cacheReport] of Object.entries(caches)) {
      console.log(`${party}: ${cacheReport.checked} balance caches checked, ${cacheReport.drift.length} drifted${report.dryRun ? "" : `, ${cacheReport.fixed} rebuilt`}`);
      for (const drift of cacheReport.drift.slice(0, 20)) {
        // A customer's figures at a branch are several numbers, the rest one.
        if (party === "customerStats") console.log(`  ≠ ${drift.name} at ${drift.branch} (${drift.customerId}, ${drift.locationId}): kept ${figures(drift.cached)}, documents ${figures(drift.truth)}`);
        else console.log(`  ≠ ${drift.name} (${drift.id}): cached ${drift.cached}, documents ${drift.truth}`);
      }
    }
    const tb = report.trialBalance;
    console.log(`Trial balance: debits ${tb.debit}, credits ${tb.credit} — ${tb.balanced ? "balanced" : "NOT BALANCED"}`);
    if (report.dryRun) console.log("Dry run: nothing was written.");
    if (report.stoppedEarly) console.log("Stopped on the time budget: run it again to continue.");
  }
  const kinds = Object.values(report.kinds);
  if (kinds.some((kind) => kind.failed.length > 0) || (report.recoveries?.failed.length ?? 0) > 0 || !report.trialBalance.balanced) code = 1;
  else if (report.stoppedEarly) code = 3;
  else if (report.dryRun && (kinds.some((kind) => kind.missing > 0) || caches.customers.drift.length > 0 || caches.suppliers.drift.length > 0 || caches.loyalty.drift.length > 0 || caches.lifetime.drift.length > 0 || caches.customerStats.drift.length > 0)) code = 2;
  // A difference only a rebuild changes stays after any other run: say so (G3; G1's RV note).
  else if (!report.rebuild && kinds.some((kind) => kind.mismatched.length > 0 || kind.unwanted.length > 0)) code = 2;
} catch (error) {
  console.error(`✗ Reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
  code = 1;
} finally {
  await closeDb().catch(() => undefined);
}
exit(code);
