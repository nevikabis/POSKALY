/**
 * pnpm seed:restaurant — a restaurant to look at, on a LOCAL development database.
 *
 * Writes, through the restaurant module's own services (so every row is valid and audited): Settings → Restaurant
 * switched on, a small menu (categories and products), three kitchen stations (Grill, Cold, Bar), three modifier
 * groups, two floors (Dining room, Terrace) with twelve tables, and nine tabs in different states, with the kitchen
 * tickets their sends made:
 *
 *   seated        T1   open, two guests, nothing ordered yet
 *   ordering      T2   items taken, not sent
 *   ordered       T3   sent a few minutes ago: the grill is cooking, the bar's ticket is new
 *   late + rush   T4   sent 16 minutes ago as a rush, still on the grill
 *   food ready    T5   every ticket ready at the pass; P2 on the terrace is half served
 *   courses       T7   the starter served, the main and the dessert held
 *   takeaway      "Pickup · Sam", one new ticket
 *   needs clearing T6  a tab opened and cancelled (the table waits to be cleared)
 *
 * It needs a business that `pnpm db:seed` has set up (an owner, a branch with a register) on a migrated database.
 *
 * WHICH DATABASE: this script writes only to a local database. The server named by DATABASE_URL (the one the app
 * reads, from `.env`) must be 127.0.0.1 or localhost, and the database written is `posify_v11_dev` unless
 * RESTAURANT_SEED_DB names another one. It never writes `posify_demo` (the shared demo), and it prints where it is
 * about to write before it writes anything.
 *
 * A second run adds nothing: every item is found by its name (or its request key, for a tab and its send) and left
 * as it is; a tab someone has since paid, moved or cancelled is not touched, and a ticket the kitchen has moved
 * further is not moved back.
 *
 *   pnpm seed:restaurant
 *   RESTAURANT_SEED_DB=posify_v11_w5t3_dev pnpm seed:restaurant
 */

import { resolve } from "node:path";
import { argv, env, exit } from "node:process";
import { fileURLToPath } from "node:url";

export const DEFAULT_SEED_DATABASE = "posify_v11_dev";
/** Databases this script never writes, whatever else is asked (the shared demo). */
export const REFUSED_DATABASES = ["posify_demo"];
/** The only servers it writes to. */
export const LOCAL_HOSTS = ["127.0.0.1", "localhost"];
/** Connection-string options that move the connection to another server or database than the URL names. */
const REDIRECTING_OPTIONS = ["host", "hostaddr", "dbname", "database", "service"];

export class SeedTargetError extends Error {}

/**
 * Where the seed would write: the server of `databaseUrl` (host, port, user) and the database `override` names, else
 * the default. Refuses (SeedTargetError) a server that is not 127.0.0.1 or localhost, a URL that redirects itself to
 * another one, and the shared demo database; answers the URL to write and its parts, never the password.
 */
export function seedTarget(databaseUrl, override) {
  if (!databaseUrl) throw new SeedTargetError("DATABASE_URL is not set: run through pnpm seed:restaurant, which loads .env.");
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new SeedTargetError("DATABASE_URL is not a URL.");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") throw new SeedTargetError(`DATABASE_URL must be a postgresql:// URL, not ${url.protocol}//.`);
  if (!LOCAL_HOSTS.includes(url.hostname.toLowerCase())) {
    throw new SeedTargetError(`The database server is "${url.hostname || "(none)"}": the restaurant seed writes only to ${LOCAL_HOSTS.join(" or ")}.`);
  }
  const redirect = REDIRECTING_OPTIONS.find((option) => url.searchParams.has(option));
  if (redirect) throw new SeedTargetError(`DATABASE_URL carries the option "${redirect}", which can point the connection elsewhere: remove it.`);
  const named = override === undefined || override === "" ? DEFAULT_SEED_DATABASE : override;
  if (!/^[A-Za-z0-9_]+$/.test(named)) throw new SeedTargetError(`"${named}" is not a database name (letters, digits and underscores).`);
  const refused = REFUSED_DATABASES.find((database) => database === named.toLowerCase() || database === decodeURIComponent(url.pathname.slice(1)).toLowerCase());
  if (refused) throw new SeedTargetError(`Refusing to write ${refused}: it is the shared demo database.`);
  url.pathname = `/${named}`;
  return { url: url.toString(), host: url.hostname, port: url.port || "5432", user: decodeURIComponent(url.username), database: named };
}

// ---------------------------------------------------------------------------------------------
// What is seeded

const FLOORS = [
  {
    name: "Dining room",
    tables: [
      { name: "T1", seats: 2, shape: "square", x: 2, y: 2 },
      { name: "T2", seats: 2, shape: "square", x: 7, y: 2 },
      { name: "T3", seats: 4, shape: "round", x: 12, y: 2 },
      { name: "T4", seats: 4, shape: "round", x: 17, y: 2 },
      { name: "T5", seats: 4, shape: "square", x: 2, y: 8 },
      { name: "T6", seats: 4, shape: "square", x: 7, y: 8 },
      { name: "T7", seats: 6, shape: "rectangle", x: 12, y: 8 },
      { name: "T8", seats: 6, shape: "rectangle", x: 17, y: 8 },
    ],
  },
  {
    name: "Terrace",
    tables: [
      { name: "P1", seats: 4, shape: "round", x: 3, y: 2 },
      { name: "P2", seats: 4, shape: "round", x: 9, y: 2 },
      { name: "P3", seats: 4, shape: "round", x: 3, y: 7 },
      { name: "P4", seats: 2, shape: "square", x: 9, y: 7 },
    ],
  },
];

const STATIONS = [
  { name: "Grill", kind: "cooking", categories: ["Mains"], isDefault: true },
  { name: "Cold", kind: "cooking", categories: ["Starters", "Desserts"] },
  { name: "Bar", kind: "bar", categories: ["Drinks"] },
];

const MODIFIER_GROUPS = [
  { name: "Cooking", minSelect: 1, maxSelect: 1, options: [{ name: "Rare" }, { name: "Medium", isDefault: true }, { name: "Well done" }] },
  { name: "Extras", minSelect: 0, maxSelect: 3, options: [{ name: "Extra cheese", priceDelta: 1.5 }, { name: "Bacon", priceDelta: 2 }, { name: "Fried egg", priceDelta: 1.2 }, { name: "Avocado", priceDelta: 2.2 }] },
  { name: "Size", minSelect: 1, maxSelect: 1, options: [{ name: "Regular", isDefault: true }, { name: "Large", priceDelta: 1 }] },
];

const MENU = [
  { sku: "RST-BRUSCHETTA", name: "Bruschetta", category: "Starters", price: 6.5 },
  { sku: "RST-SOUP", name: "Tomato soup", category: "Starters", price: 5.9 },
  { sku: "RST-SALAD", name: "Garden salad", category: "Starters", price: 7.5 },
  { sku: "RST-BURGER", name: "Beef burger", category: "Mains", price: 12.9, groups: ["Cooking", "Extras"] },
  { sku: "RST-RIBEYE", name: "Ribeye steak", category: "Mains", price: 24.5, groups: ["Cooking", "Extras"] },
  { sku: "RST-CHICKEN", name: "Grilled chicken", category: "Mains", price: 15.2, groups: ["Extras"] },
  { sku: "RST-PIZZA", name: "Margherita pizza", category: "Mains", price: 11, groups: ["Extras"] },
  { sku: "RST-CHEESECAKE", name: "Cheesecake", category: "Desserts", price: 6.9 },
  { sku: "RST-ICECREAM", name: "Ice cream", category: "Desserts", price: 4.5 },
  { sku: "RST-COLA", name: "Cola", category: "Drinks", price: 3, groups: ["Size"] },
  { sku: "RST-LEMONADE", name: "Fresh lemonade", category: "Drinks", price: 4.2, groups: ["Size"] },
  { sku: "RST-ESPRESSO", name: "Espresso", category: "Drinks", price: 2.8 },
  { sku: "RST-LAGER", name: "Lager", category: "Drinks", price: 4.8 },
];

const COURSES = ["starter", "main", "dessert"];

const line = (product, qty, options = {}) => ({ product, qty, ...options });
const medium = ["Cooking/Medium"];
const regular = ["Size/Regular"];

/**
 * The tabs. `key` makes the open and the send replayable (a second run finds the tab it made); `openedAgo` and
 * `sentAgo` are minutes before now; `tickets` says how far each station's ticket has been taken (new, preparing,
 * ready, served).
 */
const TABS = [
  { key: "t1", table: "T1", guests: 2, openedAgo: 6, lines: [] },
  {
    key: "t2",
    table: "T2",
    guests: 2,
    openedAgo: 9,
    lines: [line("Margherita pizza", 1, { seat: 1 }), line("Garden salad", 1, { seat: 2 }), line("Fresh lemonade", 2, { mods: regular, note: "No ice" })],
  },
  {
    key: "t3",
    table: "T3",
    guests: 3,
    openedAgo: 12,
    sentAgo: 4,
    lines: [line("Beef burger", 2, { mods: [...medium, "Extras/Bacon"] }), line("Grilled chicken", 1), line("Cola", 3, { mods: regular })],
    tickets: { Grill: "preparing" },
  },
  {
    key: "t4",
    table: "T4",
    guests: 4,
    openedAgo: 24,
    sentAgo: 16,
    priority: "rush",
    lines: [line("Ribeye steak", 2, { mods: ["Cooking/Rare"], note: "Birthday: candle on the dessert" }), line("Beef burger", 1, { mods: ["Cooking/Well done", "Extras/Extra cheese"] }), line("Lager", 2)],
    tickets: { Grill: "preparing", Bar: "ready" },
  },
  {
    key: "t5",
    table: "T5",
    guests: 2,
    openedAgo: 30,
    sentAgo: 14,
    lines: [line("Tomato soup", 2), line("Grilled chicken", 2, { mods: ["Extras/Avocado"] }), line("Espresso", 2)],
    tickets: { Cold: "ready", Grill: "ready", Bar: "ready" },
  },
  {
    key: "t7",
    table: "T7",
    guests: 4,
    openedAgo: 35,
    sentAgo: 25,
    holdLaterCourses: true,
    lines: [
      line("Bruschetta", 2, { course: 1 }),
      line("Ribeye steak", 2, { course: 2, mods: medium }),
      line("Beef burger", 2, { course: 2, mods: medium }),
      line("Cheesecake", 4, { course: 3 }),
    ],
    tickets: { Cold: "served" },
  },
  {
    key: "p1",
    table: "P1",
    guests: 2,
    openedAgo: 5,
    sentAgo: 2,
    lines: [line("Lager", 2), line("Fresh lemonade", 1, { mods: ["Size/Large"] })],
    tickets: {},
  },
  {
    key: "p2",
    table: "P2",
    guests: 3,
    openedAgo: 28,
    sentAgo: 13,
    lines: [line("Margherita pizza", 2), line("Garden salad", 1), line("Cola", 3, { mods: regular })],
    tickets: { Grill: "ready", Cold: "ready", Bar: "served" },
  },
  {
    key: "pickup-sam",
    kind: "pickup",
    label: "Pickup · Sam",
    openedAgo: 4,
    sentAgo: 3,
    lines: [line("Beef burger", 1, { mods: medium }), line("Margherita pizza", 1), line("Cola", 2, { mods: regular })],
    tickets: {},
  },
  // Opened and cancelled: Settings → Restaurant's clear-tables rule leaves T6 waiting to be cleared.
  { key: "t6-left", table: "T6", guests: 2, openedAgo: 55, cancelled: true, lines: [] },
];

/** A ticket's path from new; "accepted" comes first only while the kitchen accepts tickets. */
const TICKET_PATH = ["preparing", "ready", "served"];
/** When a ticket reached each stage, as a share of the minutes since it was sent still to go. */
const STAGE_LEFT = { accepted: 0.85, preparing: 0.7, ready: 0.35, served: 0.2 };

// ---------------------------------------------------------------------------------------------
// The run

const minutesAgo = (now, minutes) => new Date(now.getTime() - minutes * 60_000);

function printer() {
  let created = 0;
  let kept = 0;
  return {
    made: () => (created += 1),
    found: () => (kept += 1),
    report: (label) => console.log(`✓ ${label}: ${created} created, ${kept} already there`),
  };
}

async function main() {
  const target = seedTarget(env.DATABASE_URL, env.RESTAURANT_SEED_DB);
  console.log(`Seeding the restaurant demo into "${target.database}" on ${target.host}:${target.port} (as ${target.user}).`);
  // The app's connection reads DATABASE_URL: it now names the checked target and nothing else.
  env.DATABASE_URL = target.url;

  const { getDb, closeDb, getPool } = await import("@/lib/pg/client");
  try {
    const { rows } = await getPool().query("select current_database() as name");
    if (rows[0]?.name !== target.database) throw new SeedTargetError(`Connected to "${rows[0]?.name}", not "${target.database}": nothing was written.`);
    await seed(getDb());
  } finally {
    await closeDb().catch(() => undefined);
  }
}

async function seed(db) {
  const [
    { and, asc, eq },
    schema,
    { assertAppTables },
    { DEMO_ACCOUNTS },
    { loadPosOperatorById },
    { createCategory, listCategories },
    { createProduct },
    { createFloor, createTable, readFloorPlan },
    { createStation, readKitchenSetup },
    { createModifierGroup, listModifierGroupsPage, readProductModifierGroups, setProductModifierGroups },
    { openTab, sendTab },
    { cancelTab },
    { moveKitchenTicket },
    { restaurantSettings },
    { updateSettings },
  ] = await Promise.all([
    import("drizzle-orm"),
    import("@/lib/pg/schema"),
    import("@/lib/install/app-tables"),
    import("@/config/demo-credentials"),
    import("@/lib/pos/operator"),
    import("@/lib/catalog/categories"),
    import("@/lib/products/product-service"),
    import("@/lib/restaurant/floor-plan"),
    import("@/lib/restaurant/stations"),
    import("@/lib/restaurant/modifiers"),
    import("@/lib/restaurant/tab-lines"),
    import("@/lib/restaurant/tab-moves"),
    import("@/lib/restaurant/kitchen"),
    import("@/lib/restaurant/restaurant-switch"),
    import("@/lib/settings/settings-store"),
  ]);
  const { locations, products, registers, users } = schema;

  await assertAppTables(db);

  // --- Who and where: the owner, a branch and its till, as `pnpm db:seed` made them.
  const [owner] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.isOwner, true)).limit(1);
  if (!owner) throw new Error("This database has no owner. Run `pnpm db:seed` first (on a migrated database).");
  const [manager] = await db.select({ id: users.id }).from(users).where(eq(users.email, DEMO_ACCOUNTS.manager.email)).limit(1);
  const branches = await db.select({ id: locations._id, name: locations.name, isDefault: locations.isDefault }).from(locations).where(eq(locations.isActive, true)).orderBy(asc(locations.name));
  const home = branches.find((candidate) => candidate.isDefault) ?? branches[0];
  if (!home) throw new Error("This database has no branch. Run `pnpm db:seed` first.");
  const [till] = await db.select({ id: registers._id, name: registers.name }).from(registers).where(and(eq(registers.locationId, home.id), eq(registers.isActive, true))).orderBy(asc(registers.code)).limit(1);
  if (!till) throw new Error(`Branch "${home.name}" has no register. Run \`pnpm db:seed\` first.`);
  const operator = await loadPosOperatorById(owner.id);
  if (!operator) throw new Error("The owner cannot work a till (inactive account?).");
  console.log(`  Branch "${home.name}", register "${till.name}", worked as ${owner.name}`);

  const audit = { userId: owner.id, userEmail: owner.email, userRole: "owner" };
  const setup = { userId: owner.id, scope: { locationIds: null, registerIds: null }, audit };
  const waiter = { operator, sessionUserId: owner.id, audit, actor: { kind: "member", id: owner.id }, registerId: till.id };
  const serverIds = [owner.id, manager?.id ?? owner.id];

  // --- Settings → Restaurant.
    const current = await restaurantSettings();
  if (current.enabled !== true || current.clearTables !== true || COURSES.join() !== current.courses.join()) {
    await updateSettings({ "restaurant.enabled": true, "restaurant.clearTables": true, "restaurant.courses": COURSES });
    console.log("✓ Settings → Restaurant: switched on, clear tables, three courses");
  } else {
    console.log("✓ Settings → Restaurant: already on");
  }
  const kitchenAccepts = (await restaurantSettings()).kitchenAccept === true;

  // --- Categories and products.
  const categoryIds = new Map((await listCategories()).map((category) => [category.name, category._id]));
  let report = printer();
  for (const name of [...new Set(MENU.map((item) => item.category))]) {
    if (categoryIds.has(name)) report.found();
    else {
      categoryIds.set(name, (await createCategory({ name }, audit))._id);
      report.made();
    }
  }
  report.report("Categories");
  const productIds = new Map();
  report = printer();
  for (const item of MENU) {
    const [existing] = await db.select({ id: products._id }).from(products).where(eq(products.sku, item.sku)).limit(1);
    if (existing) {
      productIds.set(item.name, existing.id);
      report.found();
      continue;
    }
    const created = await createProduct({ name: item.name, sku: item.sku, price: item.price, categoryId: categoryIds.get(item.category), trackStock: false }, { audit });
    productIds.set(item.name, created._id);
    report.made();
  }
  report.report("Menu items");

  // --- Modifier groups, and the items that offer them.
  const groups = new Map((await listModifierGroupsPage({ limit: 200 })).groups.map((group) => [group.name, group]));
  report = printer();
  for (const group of MODIFIER_GROUPS) {
    if (groups.has(group.name)) report.found();
    else {
      groups.set(group.name, await createModifierGroup(setup, group));
      report.made();
    }
  }
  report.report("Modifier groups");
  const optionIds = new Map([...groups.values()].flatMap((group) => group.options.map((option) => [`${group.name}/${option.name}`, option.id])));
  report = printer();
  for (const item of MENU) {
    const wantedGroups = (item.groups ?? []).map((name) => groups.get(name).id);
    const held = (await readProductModifierGroups(productIds.get(item.name))).map((group) => group.id);
    if (wantedGroups.every((id) => held.includes(id))) report.found();
    else {
      await setProductModifierGroups(setup, productIds.get(item.name), [...new Set([...held, ...wantedGroups])]);
      report.made();
    }
  }
  report.report("Items offering modifiers");

  // --- Kitchen stations.
  const stationIds = new Map((await readKitchenSetup(home.id, setup.scope, { includeInactive: true })).stations.map((station) => [station.name, station.id]));
  report = printer();
  for (const station of STATIONS) {
    if (stationIds.has(station.name)) report.found();
    else {
      const created = await createStation(setup, {
        locationId: home.id,
        name: station.name,
        kind: station.kind,
        isDefault: station.isDefault === true,
        categoryIds: station.categories.map((name) => categoryIds.get(name)),
      });
      stationIds.set(station.name, created.id);
      report.made();
    }
  }
  report.report("Kitchen stations");

  // --- Floors and tables.
  const plan = await readFloorPlan(home.id, setup.scope, { includeInactive: true });
  const tableIds = new Map(plan.floors.flatMap((floor) => floor.tables.map((table) => [table.name, table.id])));
  report = printer();
  let tableReport = printer();
  for (const floorSpec of FLOORS) {
    let floor = plan.floors.find((candidate) => candidate.name === floorSpec.name);
    if (floor) report.found();
    else {
      floor = await createFloor(setup, { locationId: home.id, name: floorSpec.name });
      report.made();
    }
    for (const table of floorSpec.tables) {
      if (tableIds.has(table.name)) {
        tableReport.found();
        continue;
      }
      tableIds.set(table.name, (await createTable(setup, { floorId: floor.id, ...table })).id);
      tableReport.made();
    }
  }
  report.report("Floors");
  tableReport.report("Tables");

  // --- Tabs and tickets.
  const now = new Date();
  const lineInput = (spec) => ({
    productId: productIds.get(spec.product),
    qty: spec.qty,
    ...(spec.mods ? { modifiers: spec.mods.map((name) => ({ optionId: optionIds.get(name) })) } : {}),
    ...(spec.note ? { note: spec.note } : {}),
    ...(spec.seat ? { seat: spec.seat } : {}),
    ...(spec.course ? { course: spec.course } : {}),
  });
  report = printer();
  const ticketReport = printer();
  for (const [index, spec] of TABS.entries()) {
    const openedAt = minutesAgo(now, spec.openedAgo);
    const opened = await openTab(
      waiter,
      {
        locationId: home.id,
        registerId: till.id,
        kind: spec.kind ?? "table",
        ...(spec.table ? { tableId: tableIds.get(spec.table) } : {}),
        ...(spec.label ? { label: spec.label } : {}),
        ...(spec.guests ? { guests: spec.guests } : {}),
        serverId: serverIds[index % serverIds.length],
        lines: spec.lines.map(lineInput),
        clientRequestId: `seed-rst-${spec.key}-open`,
      },
      { now: openedAt },
    );
    if (opened.replayed) report.found();
    else report.made();
    let tab = opened.tab;
    // Someone has paid, moved or cancelled it since: not the seed's to change.
    if (tab.status !== "open") continue;

    if (spec.cancelled) {
      await cancelTab(waiter, tab.id, { version: tab.version, reason: "Seed: guests left" }, { now: minutesAgo(now, spec.openedAgo - 20) });
      continue;
    }
    if (spec.sentAgo === undefined) continue;

    const sentAt = minutesAgo(now, spec.sentAgo);
    const sent = await sendTab(
      waiter,
      tab.id,
      { version: tab.version, clientRequestId: `seed-rst-${spec.key}-send`, ...(spec.priority ? { priority: spec.priority } : {}), ...(spec.holdLaterCourses ? { holdLaterCourses: true } : {}) },
      { now: sentAt },
    );
    tab = sent.tab;
    for (const [stationName, target] of Object.entries(spec.tickets ?? {})) {
      const ticket = sent.tickets.find((candidate) => candidate.stationId === stationIds.get(stationName));
      if (!ticket) throw new Error(`The send of ${spec.key} made no ticket for ${stationName}`);
      const path = kitchenAccepts ? ["accepted", ...TICKET_PATH] : TICKET_PATH;
      const wantedStep = path.indexOf(target);
      let status = ticket.status;
      for (const step of path.slice(0, wantedStep + 1)) {
        if (path.indexOf(status) >= path.indexOf(step)) continue;
        const moved = await moveKitchenTicket({ operator }, ticket.id, { status: step }, { now: minutesAgo(now, spec.sentAgo * STAGE_LEFT[step]) });
        status = moved.status;
        ticketReport.made();
      }
      if (status === ticket.status) ticketReport.found();
    }
  }
  report.report("Tabs");
  ticketReport.report("Ticket moves");
  console.log("\nDone. Open the Tables board and the kitchen display of this database's app.");
}

const isEntry = argv[1] !== undefined && resolve(argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((error) => {
    console.error(`\n✗ Restaurant seed failed: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.stack);
    else if (env.SEED_DEBUG && error instanceof Error) console.error(error.stack);
    exit(1);
  });
}
