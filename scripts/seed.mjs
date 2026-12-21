/**
 * pnpm db:seed — a fresh, usable business for development and demos.
 *
 * Writes the settings singleton, the nine system roles, the three demo logins
 * (config/demo-credentials.ts; the owner is the account that holds
 * `isOwner`), one branch with one register, the default units and the chart's
 * system accounts. Every write is an upsert, and the seed stamps the
 * database installed: a second run is refused like an installed one, and
 * `--force` reruns it without changing what is there.
 *
 * A real installation goes through the install wizard, not this script, and
 * the script refuses a database the wizard has already set up unless
 * `--force` is given: a demo owner with a published password must never land
 * next to real sales. For the same reason it refuses to run at all with
 * NODE_ENV=production unless DEMO_MODE is on (a public demo server); `--force`
 * does not lift that.
 *
 * `--template=demo` writes the demo business on top (lib/install/demo): two
 * branches, three registers, the six roles' people, a catalogue of sixty
 * products, suppliers, customers, and thirty days of trading through the
 * real services, then audits the result (`pnpm db:seed:audit`) and fails if
 * the books or the stock do not add up. It wants an empty database
 * (`pnpm db:reset` first) and never writes a credential beyond the three
 * demo logins above.
 *
 * It needs posify's tables, which only `pnpm db:migrate` makes: without them
 * it stops and says so, and never creates one itself.
 *
 *   pnpm db:seed [--business "Corner Shop"] [--template=demo [--days 30]] [--force]
 */

import { argv, env, exit } from "node:process";

const TEMPLATES = ["demo"];

function parseArgs(args) {
  const options = { business: null, force: false, help: false, template: null, days: 30 };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--force") options.force = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--business") options.business = args[++i] ?? options.business;
    else if (arg.startsWith("--business=")) options.business = arg.slice("--business=".length);
    else if (arg === "--template") options.template = args[++i] ?? null;
    else if (arg.startsWith("--template=")) options.template = arg.slice("--template=".length);
    else if (arg === "--days") options.days = Number(args[++i]);
    else if (arg.startsWith("--days=")) options.days = Number(arg.slice("--days=".length));
    else {
      console.error(`Unknown argument: ${arg}`);
      options.help = true;
    }
  }
  if (options.template !== null && !TEMPLATES.includes(options.template)) {
    console.error(`Unknown template: ${options.template} (known: ${TEMPLATES.join(", ")})`);
    options.help = true;
  }
  if (!Number.isInteger(options.days) || options.days < 1 || options.days > 30) {
    console.error("--days takes a whole number from 1 to 30");
    options.help = true;
  }
  options.business ??= "Demo Shop";
  return options;
}

const options = parseArgs(argv.slice(2));
if (options.help) {
  console.log(`pnpm db:seed [--business "<name>"] [--template=demo [--days 30]] [--force]

  --business  The business name written to Settings → General (default "Demo Shop").
  --template  "demo": the demo business and its last 30 days of trading (an empty database only).
  --days      With the demo: how many days of trading, today included (1–30, default 30).
  --force     Seed even when the install wizard has already set this database up.
              (With NODE_ENV=production the seed runs only when DEMO_MODE=true.)

Creates: settings, system roles, the demo logins (config/demo-credentials.ts),
one branch + register, the default units, the system accounts. Idempotent.
With --template=demo: the demo business on top, audited before the script ends.`);
  exit(0);
}

// A production server is a real business unless it says it is the public
// demo: the demo sign-ins' passwords are published, so they are never written
// there, --force or not.
const { isDemoModeEnabled } = await import("@/lib/demo-mode");
if (env.NODE_ENV === "production" && !isDemoModeEnabled()) {
  console.error(
    "Refusing to seed: NODE_ENV is production and DEMO_MODE is not true. The seed writes the demo " +
      "sign-ins, whose passwords are published (config/demo-credentials.ts). Set DEMO_MODE=true for a " +
      "public demo server, or seed a development database. --force does not change this.",
  );
  exit(1);
}

if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL: run through pnpm db:seed, which loads .env.");
  exit(1);
}

const [{ getDb, closeDb }, { hashPassword }, { DEMO_ACCOUNTS }, { OWNER_DEFAULT_ROLE_SLUG }, { ensureSystemRoles, findSystemRole }, schema, { USER_ACCOUNT_STATUS }, { and, count, eq }] =
  await Promise.all([
    import("@/lib/pg/client"),
    import("better-auth/crypto"),
    import("@/config/demo-credentials"),
    import("@/config/permissions.config"),
    import("@/lib/access/system-roles"),
    import("@/lib/pg/schema"),
    import("@/config/app.config"),
    import("drizzle-orm"),
  ]);
const { ensureSystemAccounts } = await import("@/lib/accounting/accounts");
const { ensureExpenseCategories } = await import("@/lib/expenses/expense-category-seed");
const { assertAppTables } = await import("@/lib/install/app-tables");
const { DEFAULT_UNITS } = await import("@/lib/catalog/unit-rules");
const { newId } = await import("@/lib/ids");
const { loadSettingsDraft } = await import("@/lib/settings/settings-store");

const { authAccounts, authSessions, locations, registers, roles, units, users } = schema;
const db = getDb();

// The demo business (--template=demo): loaded only when asked for, since its
// history runs the sale, purchasing and accounting services.
const demo = options.template === "demo"
  ? {
      shop: (await import("@/lib/install/demo/demo-shop")).demoShop(),
      ...(await import("@/lib/install/demo/demo-master")),
      ...(await import("@/lib/install/demo/demo-settings")),
      ...(await import("@/lib/install/demo/demo-history")),
      ...(await import("@/lib/install/demo/demo-books-audit")),
      clock: await import("@/lib/install/demo/virtual-clock"),
      dates: await import("@/lib/dates/business-time"),
    }
  : null;

/** The demo is written into an empty business, never next to real records. */
async function assertEmptyForDemo() {
  const { sales, products, customers, suppliers, journals } = schema;
  for (const [table, label] of [[sales, "sales"], [products, "products"], [customers, "customers"], [suppliers, "suppliers"], [journals, "journals"]]) {
    const [row] = await db.select({ n: count() }).from(table);
    const held = Number(row?.n ?? 0);
    if (held > 0) {
      throw new Error(
        `This database already holds ${held} ${label}. The demo business is written into an empty database: ` +
          "run `pnpm db:reset` first (it empties this app's tables), then seed again.",
      );
    }
  }
}

async function seedDemoMaster() {
  const { shop } = demo;
  // The business existed the day before its first day of trading.
  const firstDay = demo.dates.addDays(demo.dates.businessDay(new Date(), shop.business.timezone), -options.days);
  const at = demo.dates.dayStart(firstDay, shop.business.timezone);
  await demo.applyDemoSettings({ ...shop, business: { ...shop.business, name: options.business } });
  const result = await demo.insertDemoMasterData(shop, {
    parts: ["organisation", "catalogue", "parties"],
    at,
    createdBy: shop.users.find((user) => user.isOwner)._id,
  });
  if (result.skipped.length > 0) throw new Error(`The demo found these tables already filled: ${result.skipped.join(", ")}`);
  console.log(
    `✓ Demo business: ${shop.locations.length} branches, ${shop.registers.length} registers, ${shop.users.length} people, ` +
      `${shop.products.length} products, ${shop.suppliers.length} suppliers, ${shop.customers.length} customers (${result.created} records)`,
  );
}

async function seedDemoHistory() {
  const until = new Date();
  console.log(`… ${options.days} days of trading through the services (this takes a few minutes)`);
  demo.clock.installClock();
  let summary;
  try {
    summary = await demo.writeDemoHistory(demo.shop, { days: options.days, until, log: (line) => console.log(line) });
  } finally {
    demo.clock.restoreClock();
  }
  console.log(
    `✓ History: ${summary.sales} sales, ${summary.returns} returns, ${summary.purchaseOrders} purchase orders, ` +
      `${summary.goodsReceipts} goods receipts, ${summary.bills} bills, ${summary.supplierPayments} supplier payments, ` +
      `${summary.expenses} expenses, ${summary.transfers} transfers, ${summary.customerReceipts} customer receipts, ${summary.quotations} quotations`,
  );
  // Fewer days squeeze the special moments together; their coverage is checked on a full run.
  const report = await demo.auditDemoBusiness(demo.shop, { history: true, coverage: options.days >= 14 });
  for (const check of report.checks) console.log(`  ${check.ok ? "✓" : "✗"} ${check.name}${check.detail ? ` — ${check.detail}` : ""}`);
  if (!report.ok) throw new Error("The demo business failed its audit (above).");
  console.log("✓ Audit: the books balance, the stock adds up, no credential was written");
}

async function seedSettings() {
  const settings = await loadSettingsDraft();
  if (settings.data.installedAt && !options.force) {
    throw new Error(
      "This database is already installed (settings.installedAt is set). " +
        "The seed is for a fresh database; pass --force to seed it anyway.",
    );
  }
  settings.set("general.storeName", options.business);
  if (!settings.get("general.storeEmail")) settings.set("general.storeEmail", DEMO_ACCOUNTS.owner.email);
  if (!settings.get("general.timezone") || settings.get("general.timezone") === "UTC") {
    settings.set("general.timezone", env.TZ || "UTC");
  }
  if (!settings.data.installedAt) settings.set("installedAt", new Date());
  await settings.save();
  console.log(`✓ Settings: ${options.business}`);
}

async function seedRoles() {
  const { created } = await ensureSystemRoles();
  const [row] = await db.select({ n: count() }).from(roles).where(eq(roles.isSystem, true));
  console.log(`✓ Roles: ${Number(row?.n ?? 0)} system roles (${created} created)`);
}

async function upsertCredentialAccount(userId, password) {
  const passwordHash = await hashPassword(password);
  const [existing] = await db
    .select({ id: authAccounts.id })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, "credential")))
    .limit(1);
  const now = new Date();
  if (existing) {
    await db.update(authAccounts).set({ password: passwordHash, updatedAt: now }).where(eq(authAccounts.id, existing.id));
  } else {
    await db.insert(authAccounts).values({
      userId,
      providerId: "credential",
      accountId: userId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  }
  // A re-seeded password ends every session the old one opened.
  await db.delete(authSessions).where(eq(authSessions.userId, userId));
}

async function seedUsers() {
  for (const [key, account] of Object.entries(DEMO_ACCOUNTS)) {
    const role = await findSystemRole(key === "owner" ? OWNER_DEFAULT_ROLE_SLUG : account.roleSlug);
    if (!role) throw new Error(`System role "${account.roleSlug}" is missing.`);
    const now = new Date();
    const changes = {
      name: account.name,
      emailVerified: true,
      roleId: role._id,
      isOwner: key === "owner",
      status: USER_ACCOUNT_STATUS.ACTIVE,
      updatedAt: now,
    };
    // By email: the demo's own person when the demo went in first, else a new account (no branches or tills).
    const [user] = await db
      .insert(users)
      .values({ id: newId(), email: account.email, twoFactorEnabled: false, createdAt: now, ...changes })
      .onConflictDoUpdate({ target: users.email, set: changes })
      .returning({ id: users.id });
    await upsertCredentialAccount(user.id, account.password);
    console.log(`✓ User: ${account.email} (${role.name}${key === "owner" ? ", owner" : ""})`);
  }
}

async function seedOrganisation() {
  let [branch] = await db.select({ _id: locations._id, name: locations.name }).from(locations).where(eq(locations.code, "MAIN")).limit(1);
  if (!branch) {
    // The business's default unless it already has one: two defaults never coexist (lib/locations).
    const [fallback] = await db.select({ _id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
    [branch] = await db
      .insert(locations)
      .values({
        name: "Main Branch",
        code: "MAIN",
        isDefault: !fallback,
        isActive: true,
        sellsAtCounter: true,
        stocksInventory: true,
        acceptsReturns: true,
      })
      .returning({ _id: locations._id, name: locations.name });
  }
  await db
    .insert(registers)
    .values({ locationId: branch._id, code: "R1", name: "Counter 1", isActive: true })
    .onConflictDoNothing({ target: [registers.locationId, registers.code] });
  let created = 0;
  for (const unit of DEFAULT_UNITS) {
    const inserted = await db
      .insert(units)
      .values({ ...unit, isActive: true })
      .onConflictDoNothing({ target: units.name })
      .returning({ _id: units._id });
    created += inserted.length;
  }
  console.log(`✓ Branch "${branch.name}" with register R1; ${created} units created`);
}

try {
  await assertAppTables(db);
  if (demo) await assertEmptyForDemo();
  await seedSettings();
  await seedRoles();
  // The demo's people, branches and units go in first, with their fixed ids:
  // the logins and the organisation below then find them by email and code.
  if (demo) await seedDemoMaster();
  await seedUsers();
  await seedOrganisation();
  const { created: accounts } = await ensureSystemAccounts();
  console.log(`✓ Chart of accounts: system accounts (${accounts} created)`);
  const { created: categories } = await ensureExpenseCategories();
  console.log(`✓ Expense categories (${categories} created)`);
  if (demo) await seedDemoHistory();
  console.log("\nSign in with:");
  for (const account of Object.values(DEMO_ACCOUNTS)) {
    console.log(`  ${account.email.padEnd(24)} ${account.password}`);
  }
} catch (error) {
  console.error(`\n✗ Seed failed: ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.stack);
  else if (env.SEED_DEBUG && error instanceof Error) console.error(error.stack);
  process.exitCode = 1;
} finally {
  await closeDb().catch(() => undefined);
}
