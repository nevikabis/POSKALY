/**
 * Performance seed (R1): a busy month of selling written into a rig's
 * database through the real services, so the reports and the dashboard are
 * timed against documents, stock movements and journals the way production
 * makes them.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json --env-file=.env scripts/perf-seed.mjs [--sales 50000] [--days 30] [--concurrency 8] [--force]
 *
 * (The scripts' tsconfig, as `pnpm db:seed` runs with: the sale service loads
 * next-intl, whose client build does not load under `--conditions=react-server`.)
 *
 * After `pnpm db:seed`. Adds two branches (three in all, two registers
 * each), 12 categories, 6 brands, 300 products with a cost, opening stock at
 * every branch, 2000 customers — then `--sales` till sales through
 * `createSale` as offline replays spread over the last `--days` days (the
 * till's own `soldAt`, business hours), so every sale moves stock through
 * the ledger and posts its journal as any sale does. One in ten names a
 * customer and a third of those go on credit; a few lines have no cost.
 *
 * Idempotent per sale (`clientRequestId` perf-<n>): a second run continues
 * where the first stopped. Refuses a database that already holds more than
 * a thousand sales not made by it, unless `--force`. Never point it at a
 * real shop's database.
 *
 * The products and customers are written as the product and customer
 * services save them (lib/install/demo/demo-master.ts `writeProductDocument`,
 * `writeCustomerDocument`), with their search keys.
 */
import { argv, env, exit } from "node:process";

function option(name, fallback) {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? fallback : Number(argv[at + 1]);
}
const SALES = option("sales", 50_000);
const DAYS = Math.min(option("days", 30), 29);
const CONCURRENCY = option("concurrency", 8);
const FORCE = argv.includes("--force");
if (!env.DATABASE_URL) {
  console.error("Missing DATABASE_URL: run with --env-file=.env");
  exit(1);
}

const [{ getDb, closeDb }, schema, { arrayContains, asc, count, eq, isNull, like, notLike, or }, { createSale }, { applyStockMovements }, { createSystemAuditContext }] = await Promise.all([
  import("@/lib/pg/client"),
  import("@/lib/pg/schema"),
  import("drizzle-orm"),
  import("@/lib/sales/create-sale"),
  import("@/lib/inventory/stock-ledger"),
  import("@/lib/audit"),
]);
const { assertAppTables } = await import("@/lib/install/app-tables");
const { writeCustomerDocument, writeProductDocument } = await import("@/lib/install/demo/demo-master");
const { runTransaction } = await import("@/lib/pg/transaction");
const { brands: brandsTable, categories: categoriesTable, customers: customersTable, locations, products: productsTable, registers: registersTable, sales, units, users } = schema;
const db = getDb();

await assertAppTables(db);
const [{ n: foreign }] = await db
  .select({ n: count() })
  .from(sales)
  .where(or(isNull(sales.clientRequestId), notLike(sales.clientRequestId, "perf-%")));
if (foreign > 1000 && !FORCE) {
  console.error(`This database holds ${foreign} sales the seed did not make. Pass --force if it really is a rig.`);
  exit(1);
}

const [owner] = await db.select({ _id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.isOwner, true)).limit(1);
if (!owner) {
  console.error("No owner: run pnpm db:seed first.");
  exit(1);
}
/** The first of a table's rows, in the order they were made. */
const first = async (table, where) => (await db.select().from(table).where(where).orderBy(asc(table.createdAt), asc(table._id)).limit(1))[0];
const piece =
  (await first(units, eq(units.decimals, 0))) ??
  (await db.insert(units).values({ name: "Piece", symbol: "pc", decimals: 0 }).returning())[0];

// Branches and registers.
const main = await first(locations, eq(locations.isDefault, true));
const branches = [main];
for (const [name, code] of [["Perf Mall", "PMALL"], ["Perf Airport", "PAIR"]]) {
  branches.push((await first(locations, eq(locations.code, code))) ?? (await db.insert(locations).values({ name, code }).returning())[0]);
}
const registers = [];
for (const branch of branches) {
  const existing = await db.select().from(registersTable).where(eq(registersTable.locationId, branch._id)).orderBy(asc(registersTable.createdAt), asc(registersTable._id));
  for (let i = existing.length; i < 2; i += 1) {
    existing.push((await db.insert(registersTable).values({ name: `${branch.name} till ${i + 1}`, code: `${branch.code}-T${i + 1}`, locationId: branch._id }).returning())[0]);
  }
  registers.push(...existing.slice(0, 2).map((register) => ({ ...register, locationId: branch._id })));
}

// Catalogue.
const categories = [];
for (let i = 1; i <= 12; i += 1) {
  const slug = `perf-category-${i}`;
  categories.push((await first(categoriesTable, eq(categoriesTable.slug, slug))) ?? (await db.insert(categoriesTable).values({ name: `Perf category ${i}`, slug }).returning())[0]);
}
const brands = [];
for (let i = 1; i <= 6; i += 1) {
  const slug = `perf-brand-${i}`;
  brands.push((await first(brandsTable, eq(brandsTable.slug, slug))) ?? (await db.insert(brandsTable).values({ name: `Perf brand ${i}`, slug }).returning())[0]);
}
// In SKU order: the order the seed made them, so a rerun plans the same sales.
const perfProducts = () => db.select().from(productsTable).where(like(productsTable.sku, "PERF-%")).orderBy(asc(productsTable.sku));
let products = await perfProducts();
if (products.length < 300) {
  const have = new Set(products.map((product) => product.sku));
  for (let i = 1; i <= 300; i += 1) {
    const sku = `PERF-${String(i).padStart(4, "0")}`;
    if (have.has(sku)) continue;
    const price = 2 + ((i * 37) % 98);
    // Every 25th product has no cost: the reports must say "margin unknown", never count it as profit.
    await runTransaction("perf.product", (tx) =>
      writeProductDocument(
        tx,
        {
          name: `Perf item ${i}`,
          sku,
          price,
          ...(i % 25 === 0 ? {} : { cost: Math.round(price * 0.6 * 100) / 100 }),
          unitId: piece._id,
          categoryId: categories[i % categories.length]._id,
          ...(i % 7 === 0 ? {} : { brandId: brands[i % brands.length]._id }),
          trackStock: true,
          status: "active",
        },
        new Date(),
      ),
    );
  }
  products = await perfProducts();
}

// Opening stock: enough at every branch that a month of sales never oversells.
for (const branch of branches) {
  await applyStockMovements(
    products.map((product) => ({
      productId: String(product._id),
      locationId: String(branch._id),
      qty: 2000,
      kind: "opening",
      ...(typeof product.cost === "number" ? { unitCost: product.cost } : {}),
      source: { kind: "opening_import", id: String(product._id) },
      ref: String(product._id),
    })),
    { key: `perf-opening:${branch._id}`, actor: { userId: String(owner._id) } },
  );
}

// Customers.
const perfTag = arrayContains(customersTable.tags, ["perf"]);
const [{ n: perfCustomers }] = await db.select({ n: count() }).from(customersTable).where(perfTag);
if (perfCustomers < 2000) {
  // The ones a stopped run already wrote stay as they are.
  const have = new Set((await db.select({ name: customersTable.name }).from(customersTable).where(perfTag)).map((row) => row.name));
  const at = new Date();
  await runTransaction("perf.customers", async (tx) => {
    for (let i = 0; i < 2000; i += 1) {
      const name = `Perf customer ${i + 1}`;
      if (have.has(name)) continue;
      await writeCustomerDocument(tx, { name, phone: `+88017${String(10_000_000 + i).slice(-8)}`, tags: ["perf"], creditLimit: 100_000 }, at);
    }
  });
}
// In the order they were made (their ids rise with it), so a rerun plans the same sales.
const customers = await db.select({ _id: customersTable._id }).from(customersTable).where(perfTag).orderBy(asc(customersTable._id));

const operator = {
  id: String(owner._id),
  name: owner.name,
  email: owner.email,
  isOwner: true,
  roleSlug: "administrator",
  permissions: ["pos.access", "pos.discount", "pos.credit_sale", "sales.create", "sales.view", "customers.create"],
  locationIds: [],
  registerIds: [],
  switched: false,
};
const actor = { operator, sessionUserId: String(owner._id), audit: createSystemAuditContext() };

// A deterministic stream of sales, spread over the last DAYS days between 09:00 and 21:00 in UTC+6.
let seed = 42;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const now = Date.now();
const plan = Array.from({ length: SALES }, (_, n) => {
  // Day 0 is today: its sales fall before now, so the dashboard has a today.
  const day = Math.floor(random() * DAYS);
  const minute = 3 * 60 + Math.floor(random() * 12 * 60); // 09:00–21:00 at UTC+6
  let at = new Date(Math.floor((now - day * 86_400_000) / 86_400_000) * 86_400_000 + minute * 60_000 + Math.floor(random() * 60_000));
  if (at.getTime() > now - 60_000) at = new Date(now - 60_000 - Math.floor(random() * 6 * 3_600_000));
  const register = registers[Math.floor(random() * registers.length)];
  const lines = Array.from({ length: 1 + Math.floor(random() * 4) }, () => ({
    productId: String(products[Math.floor(random() * products.length)]._id),
    qty: 1 + Math.floor(random() * 3),
  }));
  const named = random() < 0.1;
  return {
    n,
    soldAt: at,
    register,
    lines: [...new Map(lines.map((line) => [line.productId, line])).values()],
    customerId: named ? String(customers[Math.floor(random() * customers.length)]._id) : null,
    credit: named && random() < 0.33,
    card: random() < 0.4,
  };
});

/** Sale n's till key: at least eight characters, as T1's pattern asks. */
const keyOf = (n) => `perf-${String(n).padStart(3, "0")}`;
const done = new Set((await db.select({ clientRequestId: sales.clientRequestId }).from(sales).where(like(sales.clientRequestId, "perf-%"))).map((sale) => sale.clientRequestId));
const todo = plan.filter((entry) => !done.has(keyOf(entry.n)));
console.log(`${done.size} perf sales already there; writing ${todo.length} with ${CONCURRENCY} at a time…`);

const started = Date.now();
let written = 0;
let failed = 0;
async function sell(entry) {
  const price = (productId) => products.find((product) => String(product._id) === productId).price;
  const gross = entry.lines.reduce((sum, line) => sum + price(line.productId) * line.qty, 0);
  try {
    // The seeded products carry no tax, so the total is the shelf price × units; a credit sale pays nothing now.
    await createSale(
      {
        channel: "pos",
        registerId: String(entry.register._id),
        lines: entry.lines,
        customerId: entry.customerId,
        tenders: entry.credit ? [] : [entry.card ? { kind: "card", amount: gross } : { kind: "cash", amount: gross, tendered: Math.ceil(gross / 10) * 10 }],
        onCredit: entry.credit,
        clientRequestId: keyOf(entry.n),
        localReceiptNumber: `PERF-${entry.n}`,
        soldAt: entry.soldAt.toISOString(),
      },
      actor,
    );
    written += 1;
  } catch (error) {
    failed += 1;
    if (failed <= 5) console.error(`${keyOf(entry.n)}:`, error?.message ?? error);
  }
  if ((written + failed) % 1000 === 0) {
    const rate = (written + failed) / ((Date.now() - started) / 1000);
    console.log(`${written + failed}/${todo.length} (${failed} failed), ${rate.toFixed(1)}/s`);
  }
}
const queue = [...todo];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) await sell(queue.shift());
}));
console.log(`done: ${written} written, ${failed} failed in ${((Date.now() - started) / 1000).toFixed(0)} s`);
await closeDb();
